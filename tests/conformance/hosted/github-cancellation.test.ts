import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHub } from "../../../.github/integrations/workflows/github.ts";
import { localGit } from "../../../packages/workflow-runtime/src/workspace-files.ts";

test("production Git authentication propagates owning cancellation through installation and token requests", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

  for (const stage of ["installation", "access_tokens"]) {
    const cancellation = new AbortController(), reason = Error(`Cancelled during ${stage}`);
    let requests = 0, aborted = false;
    const transport = (async (url: string, options: RequestInit) => {
      requests++;

      if (!url.endsWith(stage)) return Response.json({ id: 1 });

      return new Promise<Response>((_resolve, reject) => {
        options.signal!.addEventListener("abort", () => { aborted = true; reject(options.signal!.reason); }, { once: true });
        cancellation.abort(reason);
      });
    }) as typeof fetch;
    const github = new GitHub({ AGENT_APP_ID: "1", AGENT_APP_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString() }, transport);

    await assert.rejects(github.git("/must-not-launch", ["push"], "owner/repo", true, cancellation.signal), error => error === reason);
    assert(aborted); assert.equal(requests, stage === "installation" ? 1 : 2);
  }
});

test("production Git cancellation terminates an actual push and TERM-resistant redirected descendant without replay", { timeout: 30000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "github-cancel-"));

  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo"), remote = join(root, "remote.git");

  await mkdir(repo); await mkdir(remote);
  localGit(repo, ["init", "--quiet", "-b", "main"]); localGit(remote, ["init", "--bare", "--quiet"]);
  await writeFile(join(repo, "source.txt"), "candidate\n"); localGit(repo, ["add", "."]);
  localGit(repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "candidate"]);
  const cancellation = new AbortController(), reason = Error("Cancel pending receive hook");
  let hooks = 0, closed = false;
  let helperPid: number | undefined;
  let connectionClosed!: () => void;
  const closure = new Promise<void>(ok => { connectionClosed = ok; });
  const server = createServer((req, res) => {
    helperPid = Number(req.headers["x-test-pid"]); assert(Number.isSafeInteger(helperPid) && helperPid > 1);
    hooks++; res.once("close", () => { closed = true; connectionClosed(); }); cancellation.abort(reason);
  });

  await new Promise<void>(ok => server.listen(0, "127.0.0.1", ok));
  t.after(async () => { if (helperPid) try { process.kill(helperPid, "SIGKILL"); } catch {}

    server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok())); });
  const descendant = `process.on('SIGTERM',()=>{});require('node:http').get('http://127.0.0.1:${(server.address() as any).port}/pending',{headers:{'x-test-pid':String(process.pid)}});setInterval(()=>{},1000);`;

  await writeFile(join(remote, "hooks/pre-receive"), `#!${process.execPath}\nrequire('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:'ignore'});setInterval(()=>{},1000);\n`, { mode: 0o700 });
  const github = new GitHub(); let tokens = 0;

  github.token = async () => { tokens++;

    return "fixture-token"; };

  assert.equal(await github.git(repo, ["rev-parse", "HEAD"], "owner/repo"), localGit(repo, ["rev-parse", "HEAD"]));
  const started = Date.now();

  await assert.rejects(github.git(repo, ["push", remote, "HEAD:refs/heads/main"], "owner/repo", true, cancellation.signal), error => error === reason);
  // Server observation of TCP closure is asynchronous relative to child close;
  // wait for that actual event, not a synchronous boolean or an arbitrary sleep.
  let watchdog: ReturnType<typeof setTimeout> | undefined;

  try { await Promise.race([closure, new Promise<never>((_ok, fail) => { watchdog = setTimeout(() => fail(Error("Owned descendant survived Git settlement")), 5000); })]); }
  finally { clearTimeout(watchdog); }

  assert(Date.now() - started < 10000, "Owning abort must not wait for the180s transport ceiling");
  assert.equal(hooks, 1); assert(closed, "The TERM-resistant descendant connection must close after owning cancellation");
  assert.equal(tokens, 2); assert.equal(localGit(remote, ["ls-remote", remote, "refs/heads/main"]), "", "Interrupted publication is not retried");
});
