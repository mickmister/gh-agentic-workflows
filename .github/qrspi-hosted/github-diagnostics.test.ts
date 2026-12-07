import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHub, redactGitDiagnostic, type GitDiagnostic } from "./github.ts";
import { localGit } from "./workspace.ts";

test("known host secrets and minted header encodings are removed before truncation", () => {
  const secret = "ghs_secret/value";
  const text = [secret, encodeURIComponent(secret), Buffer.from(`x-access-token:${secret}`).toString("base64"),
    `Authorization: Bearer ${secret}`, "https://user:password@github.com/owner/repo"].join("\n");
  const redacted = redactGitDiagnostic(text, [secret]);
  assert(!redacted.includes(secret)); assert(!redacted.includes("password"));
  assert(!redacted.includes(Buffer.from(`x-access-token:${secret}`).toString("base64")));
});

test("actual rejected Git push retains useful bounded private stderr, compact error only", async t => {
  const root = await mkdtemp(join(tmpdir(), "git-diagnostic-")); t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo"), remote = join(root, "remote"); await mkdir(repo); await mkdir(remote);
  localGit(repo, ["init", "-qb", "main"]); localGit(remote, ["init", "--bare", "-q"]);
  await writeFile(join(repo, "file"), "candidate"); localGit(repo, ["add", "."]);
  localGit(repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "candidate"]);
  const token = "minted-fixture-secret", host = "host-fixture-secret", apiKey = "inference/key+private";
  const variants = [apiKey, encodeURIComponent(apiKey), Buffer.from(apiKey).toString("base64"), Buffer.from(`x-access-token:${apiKey}`).toString("base64")];
  await writeFile(join(remote, "hooks/pre-receive"), `#!/bin/sh\necho 'workflow path rejected ${token} ${host} ${variants.join(" ")}' >&2\necho 'AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}' >&2\nexit 1\n`, { mode: 0o700 });
  const diagnostics: GitDiagnostic[] = [];
  const github = new GitHub({ ...process.env, HOST_TOKEN: host, INFERENCE_API_KEY: apiKey }, fetch, async value => { diagnostics.push(value); });
  github.token = async () => token;
  await assert.rejects(github.git(repo, ["push", remote, "HEAD:refs/heads/main"], "owner/repo", true), error => {
    assert(error instanceof Error); assert.match(error.message, /private diagnostic/);
    assert(!error.message.includes("workflow path")); assert(!error.message.includes(token)); return true;
  });
  assert.equal(diagnostics.length, 1); assert.equal(diagnostics[0].status, 1);
  assert.match(diagnostics[0].stderr, /workflow path rejected/);
  assert(!JSON.stringify(diagnostics).includes(token)); assert(!JSON.stringify(diagnostics).includes(host));
  for (const value of variants) assert(!JSON.stringify(diagnostics).includes(value));
  assert(diagnostics[0].stderr.length <= 32000);
});
