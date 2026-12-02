import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, chmod, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { Documents } from "./documents.ts";
import { publicationCommand, publicationScope, publicationBackoff, PublicationCommandError } from "./publication-command.ts";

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
if(write) fs.writeFileSync(state,String(++count));
const fault=()=>{console.log(JSON.stringify({error:{code:mode==='permanent'?'forbidden':'fetch_failed',message:mode==='permanent'?'access denied':'connection reset by peer test-secret-value'}}));process.exit(1)};
if(write && (mode==='exhausted'||mode==='permanent'||mode==='transient'&&count===1))fault();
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
  const program = `process.on('SIGTERM',()=>{});require('node:http').get(${JSON.stringify(url)},()=>{});setInterval(()=>{},1000)`;
  try {
    await assert.rejects(publicationScope({ signal: controller.signal }, (signal, deadline) =>
      publicationCommand(process.execPath, ["-e", program], process.cwd(), signal, deadline)), error => error === reason);
    await Promise.race([connectionClosed, new Promise((_, fail) => { const t = setTimeout(() => fail(new Error("Connection survived cancellation")), 5000); t.unref(); })]);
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
  const waiting = publicationBackoff(1, cancellation.signal); cancellation.abort(reason);
  await assert.rejects(waiting, error => error === reason);
});
