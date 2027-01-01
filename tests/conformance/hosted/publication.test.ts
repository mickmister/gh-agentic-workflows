import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, chmod, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { Documents, publish } from "../../../agent-workflows/qrspi/helpers/documents.ts";
import { publicationCommand, publicationScope, publicationBackoff, publicationDiagnostic, privateCommandDiagnostic, PublicationCommandError } from "../../../packages/workflow-runtime/src/publication-command.ts";

test("hosted document observations obey cancellation and the remaining inherited request deadline", async()=>{
  const prior={...process.env},home=await mkdtemp(join(tmpdir(),'publication-observation-'));

  try {
    const bin=join(home,'bin');

    await mkdir(bin);
    await writeFile(join(bin,'nugs'),`#!${process.execPath}\nsetInterval(()=>{},1000);`);await chmod(join(bin,'nugs'),0o700);
    Object.assign(process.env,{PATH:bin+':'+prior.PATH,NUGS_STORAGE_URL:'fixture'});
    const seed={workspace:'fixture',workspace_ref:'ws-'+'a'.repeat(32),engagement:'fixture'};
    let ticked=false;const timer=setTimeout(()=>{ticked=true;},20);
    const start=Date.now();

    process.env.WORKFLOW_EXECUTION_DEADLINE=String(start+150);
    const docs=new Documents(home,'fixture',{deadline:start+180000});

    await assert.rejects(docs.readyAsync(seed),/Publication deadline exceeded/);
    clearTimeout(timer);assert(ticked,'Observations must not block the deadline timer');assert(Date.now()-start<1500);
    await assert.rejects(docs.pin({resource:'threads/fixture/result.md',version_kind:'git-blob',version:'a'.repeat(40),snapshot:'b'.repeat(40)}),/deadline exceeded/);
    delete process.env.WORKFLOW_EXECUTION_DEADLINE;
    const canceled=new AbortController(),reason=Error('Owning observation canceled');
    const pending=new Documents(home,'fixture',{signal:canceled.signal}).readyAsync(seed);

    setTimeout(()=>canceled.abort(reason),50);await assert.rejects(pending,error=>error===reason);
    // Exercise the actual workflow-owned publication binding, not a cooperative
    // probe: an already consumed request budget cannot become a fresh 180s scope.
    process.env.WORKFLOW_HOME=home;process.env.WORKFLOW_EXECUTION_DEADLINE=String(Date.now()-1);
    const {run}=await import(new URL('../../../agent-workflows/publication-host.ts',import.meta.url).href);

    await assert.rejects(run({request:{policy:{timeoutSeconds:180},inputs:{packet:{}}} as any,definition:'schema_version: "1.0"'}),/deadline exceeded/);
  } finally {process.env=prior;await rm(home,{recursive:true,force:true});}
});

test("publication retries reconcile real published-nugs writes without duplicate or conflicting updates", async () => {
  const prior = { ...process.env }, home = await mkdtemp(join(tmpdir(), "publication-"));

  try {
    const bin = join(home, "bin"), root = join(home, "workspace"), remote = join(home, "storage.git");

    await mkdir(bin); await mkdir(root);
    execFileSync("git", ["init", "--bare", "--quiet", remote]);
    // Fault injection surrounds the published CLI; storage/readback/version
    // semantics remain real, with an actual private bare Git remote.
    const real = resolve("node_modules/@mickmister/nugs/bin/nugs.js");

    await writeFile(join(bin, "nugs"), `#!${process.execPath}
const fs=require('node:fs'), cp=require('node:child_process');
const args=process.argv.slice(2), mode=process.env.FAULT_MODE, state=process.env.FAULT_STATE;
const input=fs.readFileSync(0), write=args[1]==='upsert';
let count=Number(fs.existsSync(state)?fs.readFileSync(state,'utf8'):0);
if(write) {
  fs.writeFileSync(state,String(++count));
  fs.appendFileSync(state+'.args',JSON.stringify({args,caller:process.ppid})+'\\n');
}
if(write&&mode==='hang') {
 cp.spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});require('node:http').get(process.env.FAULT_HANG_URL,()=>{});setInterval(()=>{},1000)"],{stdio:'ignore'});
 process.on('SIGTERM',()=>{});setInterval(()=>{},1000);return;
}
const fault=()=>{console.log(JSON.stringify({error:{code:mode==='permanent'?'forbidden':'fetch_failed',message:mode==='permanent'?'access denied':'connection reset by peer test-secret-value'}}));process.exit(1)};
if(mode==='unavailable'||write && (mode==='exhausted'||mode==='permanent'||mode==='transient'&&count===1))fault();
const result=cp.spawnSync(process.execPath,[${JSON.stringify(real)},...args],{input:write&&mode==='conflict'&&count===1?'concurrent content':input,encoding:'utf8'});
if(write&&count===1&&(mode==='lost-ack'||mode==='conflict')&&result.status===0)fault();
process.stdout.write(result.stdout||'');process.stderr.write(result.stderr||'');process.exit(result.status??1);
`);
    await chmod(join(bin, "nugs"), 0o700);
    Object.assign(process.env, { HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_CACHE_HOME: join(home, "cache"),
      PATH: `${bin}:${process.env.PATH}`, NUGS_STORAGE_URL: remote, TEST_SECRET: "test-secret-value" });

    for (const mode of ["transient", "lost-ack", "conflict", "permanent", "exhausted"]) {
      process.env.FAULT_MODE = mode; process.env.FAULT_STATE = join(home, mode);
      const diagnostics: any[] = [], docs = new Documents(root, "fixture", { diagnostic: async value => { diagnostics.push(value); } });
      const resource = `threads/fixture/${mode}.md`;

      if (["transient", "lost-ack"].includes(mode)) {
        const pin = await docs.save(resource, "intended content");

        assert.equal(await docs.pin(pin), "intended content");
        assert.equal(Number(await readFile(process.env.FAULT_STATE, "utf8")), mode === "transient" ? 2 : 1);
      } else {
        await assert.rejects(docs.save(resource, "intended content"), mode === "conflict" ? /Publication conflict/ : /Publication command failed/);
        assert.equal(Number(await readFile(process.env.FAULT_STATE, "utf8")), mode === "exhausted" ? 3 : 1);

        if (mode === "conflict") assert.equal(docs.read(resource).text, "concurrent content");
      }

      assert(diagnostics.length > 0);
      assert(!JSON.stringify(diagnostics).includes("test-secret-value"));
      assert(JSON.stringify(diagnostics).includes("status"));
    }

    process.env.FAULT_MODE = "none"; process.env.FAULT_STATE = join(home, "versions");
    const docs = new Documents(root, "fixture"), initial = await docs.save("threads/fixture/versions.md", "old");
    const updated = await docs.save(initial.resource, "new", initial);

    await assert.rejects(docs.save(initial.resource, "stale", initial), /Publication conflict/);
    assert.equal(await docs.pin(updated), "new");
    assert.equal(await docs.pin(initial), "old", "Old revision remains pinned and readable");

    process.env.FAULT_MODE = "transient"; process.env.FAULT_STATE = join(home, "update-retry");
    const afterRetry = await docs.save(initial.resource, "after retry", updated);
    const attempts = (await readFile(process.env.FAULT_STATE + ".args", "utf8")).trim().split("\n").map(line => JSON.parse(line));

    assert.equal(attempts.length, 2);
    for (const attempt of attempts) assert.equal(attempt.args[attempt.args.indexOf("--expected") + 1], updated.version);
    assert.equal(await docs.pin(afterRetry), "after retry");

    process.env.FAULT_MODE = "unavailable"; process.env.FAULT_STATE = join(home, "unavailable");
    await assert.rejects(docs.save("threads/fixture/unavailable.md", "do not repeat"), /Publication command failed/);
    assert.equal(await readFile(process.env.FAULT_STATE, "utf8"), "1", "Unavailable reconciliation cannot authorize another write");

    process.env.FAULT_MODE = "transient"; process.env.FAULT_STATE = join(home, "hung-diagnostic");
    await assert.rejects(new Documents(root, "fixture", { deadline: Date.now() + 400,
      diagnostic: async () => new Promise(() => {}) }).save("threads/fixture/hung.md", "do not repeat"), /deadline/);
    assert.equal(await readFile(process.env.FAULT_STATE, "utf8"), "1");

    if (process.env.GITHUB_ULTIMATE_ROOT) {
      // The production review CLI invokes the real nugs transport, not a mock
      // publisher. A recovered write must not rerun CLI validation/publication.
      process.env.REVIEW_REPOSITORY = "test/storage"; process.env.REVIEW_APP_URL = "https://example.invalid/";
      process.env.FAULT_MODE = "none"; process.env.FAULT_STATE = join(home, "review-body");
      const body = await docs.save("threads/task-fixture/context.md", "# Review fixture\n");
      const request = { kind: "review-request", schema_version: 1, request_id: "retry-fixture", revision_id: "one", workspace: "fixture",
        bead_id: "task-fixture", thread: "threads/task-fixture", title: "Publication retry", purpose: "Verify transport recovery", question: "Any findings?",
        status: "published", change_kind: "implemented", members: [{ kind: "document", id: "context", label: "Context", target: body }] };
      const diagnostics: any[] = [], publisher = new Documents(root, "fixture", { diagnostic: async value => { diagnostics.push(value); } });

      process.env.FAULT_MODE = "transient"; process.env.FAULT_STATE = join(home, "review-transport");
      const publication = await publish(process.env.GITHUB_ULTIMATE_ROOT, publisher, request);

      assert.equal(JSON.parse(await docs.pin(publication.pin)).request_id, request.request_id);
      const writes = (await readFile(process.env.FAULT_STATE + ".args", "utf8")).trim().split("\n").map(line => JSON.parse(line));

      assert.equal(writes.length, 2); assert.equal(new Set(writes.map(call => call.caller)).size, 1, "Same transport process retries, not another review CLI invocation");
      assert(diagnostics.some(value => value.operation === "review-transport" && value.stderr.includes("fetch_failed")));
      assert(!JSON.stringify(diagnostics).includes("test-secret-value"));
      process.env.FAULT_STATE = join(home, "review-transport-update");
      const amended = await publish(process.env.GITHUB_ULTIMATE_ROOT, publisher, { ...request, revision_id: "two" }, publication.pin);
      const updateWrites = (await readFile(process.env.FAULT_STATE + ".args", "utf8")).trim().split("\n").map(line => JSON.parse(line));

      assert.equal(updateWrites.length, 2);
      for (const write of updateWrites) assert.equal(write.args[write.args.indexOf("--expected") + 1], publication.pin.version);
      assert.equal(JSON.parse(await docs.pin(amended.pin)).revision_id, "two");

      // Interrupt the actual review CLI -> nugs transport -> shim -> owned
      // descendant tree only once its descendant has established a real socket.
      const cancellation = new AbortController(), reason = new Error("cancel actual review transport");
      let closed!: () => void;
      const connectionClosed = new Promise<void>(ok => { closed = ok; });
      const server = createServer((_req, res) => { res.once("close", closed); cancellation.abort(reason); });

      await new Promise<void>(ok => server.listen(0, "127.0.0.1", ok));
      process.env.FAULT_HANG_URL = `http://127.0.0.1:${(server.address() as any).port}`;
      process.env.FAULT_MODE = "hang"; process.env.FAULT_STATE = join(home, "review-transport-cancel");

      try {
        await assert.rejects(publish(process.env.GITHUB_ULTIMATE_ROOT, new Documents(root, "fixture", { signal: cancellation.signal }),
          { ...request, request_id: "cancel-fixture" }), error => error === reason);
        await Promise.race([connectionClosed, new Promise((_, fail) => { const t = setTimeout(() => fail(new Error("Transport descendant survived")), 5000);

          t.unref(); })]);
        assert.equal(await readFile(process.env.FAULT_STATE, "utf8"), "1");
        assert.equal((privateCommandDiagnostic(reason) as any).category, "publication-command");
      } finally { server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok())); }
    }

    process.env.FAULT_MODE = "exhausted"; process.env.FAULT_STATE = join(home, "backoff-cancel");
    const controller = new AbortController(), reason = new Error("cancel publication backoff");
    const cancelled = new Documents(root, "fixture", { signal: controller.signal, diagnostic: async () => { controller.abort(reason); } });

    await assert.rejects(cancelled.save("threads/fixture/cancel.md", "never written"), error => error === reason);
    assert.equal(await readFile(process.env.FAULT_STATE, "utf8"), "1");
    await assert.rejects(new Documents(root, "fixture", { deadline: Date.now() - 1 }).save("threads/fixture/expired.md", "never written"), /deadline/);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in prior)) delete process.env[key];
    Object.assign(process.env, prior); await rm(home, { recursive: true, force: true });
  }
});

test("publication cancellation kills the owned subprocess group and preserves the owning reason", async () => {
  const controller = new AbortController(), reason = new Error("owning cancellation");
  let closed!: () => void;
  const connectionClosed = new Promise<void>(ok => { closed = ok; });
  const server = createServer((_req, response) => { response.once("close", closed); controller.abort(reason); });

  await new Promise<void>(ok => server.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(server.address() as any).port}`;
  const descendant = `process.on('SIGTERM',()=>{});require('node:http').get(${JSON.stringify(url)},()=>{});setInterval(()=>{},1000)`;
  const program = `require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:'ignore'});process.on('SIGTERM',()=>{});setInterval(()=>{},1000)`;

  try {
    await assert.rejects(publicationScope({ signal: controller.signal }, (signal, deadline) =>
      publicationCommand(process.execPath, ["-e", program], process.cwd(), signal, deadline)), error => error === reason);
    const diagnostic = privateCommandDiagnostic(reason) as any;

    assert.equal(diagnostic.category, "publication-command"); assert.equal(diagnostic.signal, "SIGKILL");
    await Promise.race([connectionClosed, new Promise((_, fail) => { const t = setTimeout(() => fail(new Error("Connection survived cancellation")), 5000);

      t.unref(); })]);
  } finally { server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok())); }
});

test("publication deadline covers an in-flight process and error diagnostics do not expose credentials", async () => {
  await assert.rejects(publicationScope({ deadline: Date.now() + 100 }, (signal, deadline) =>
    publicationCommand(process.execPath, ["-e", "setInterval(()=>{},1000)"], process.cwd(), signal, deadline)), /deadline/);
  const error = new PublicationCommandError(1, null, "", "https://user:password@example.invalid Bearer credential");

  assert(!JSON.stringify(error.diagnostic).includes("password"));
  assert(!JSON.stringify(error.diagnostic).includes("Bearer credential"));
  await assert.rejects(publicationScope({ deadline: Date.now() + 30 }, signal => publicationBackoff(1, signal)), /deadline/);
  const cancellation = new AbortController(), reason = new Error("cancel during backoff");
  const waiting = publicationBackoff(1, cancellation.signal);

  cancellation.abort(reason);
  await assert.rejects(waiting, error => error === reason);
  await assert.rejects(publicationScope({ deadline: Date.now() + 50 }, signal =>
    publicationDiagnostic({ diagnostic: async () => new Promise(() => {}) }, { observation: "test" }, signal)), /deadline/);
  await assert.rejects(publicationScope({ deadline: Date.now() + 300 }, (signal, deadline) =>
    publicationCommand(process.execPath, ["-e", "console.error('diagnostic fixture');console.log('{}')"], process.cwd(), signal, deadline,
      undefined, {}, async () => new Promise(() => {}))), /deadline/);
});
