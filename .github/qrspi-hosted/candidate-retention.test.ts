import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { retainCandidate, materializeCandidate, observeCandidatePublication } from "./candidate-retention.ts";
import { localGit } from "./workspace.ts";
import { Development } from "./development.ts";
import { Sources } from "./source.ts";
import { ExecutionEvidence } from "./execution.ts";

test("full private closure restores exact candidate and ancestry without source remote", async t => {
  const root = await mkdtemp(join(tmpdir(), "closure-")); t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "source"), restored = join(root, "restored"); await mkdir(source); await mkdir(restored);
  localGit(source, ["init", "-qb", "main"]); localGit(restored, ["init", "-q"]);
  localGit(source, ["config", "user.name", "Fixture"]); localGit(source, ["config", "user.email", "fixture@example.com"]);
  await writeFile(join(source, "file"), "base"); localGit(source, ["add", "."]); localGit(source, ["commit", "-qm", "base"]);
  const base = localGit(source, ["rev-parse", "HEAD"]);
  await writeFile(join(source, "file"), "candidate"); localGit(source, ["commit", "-qam", "candidate"]);
  const candidate = localGit(source, ["rev-parse", "HEAD"]), objects = new Map<string, any>();
  const retained = await retainCandidate(source, root, { repository: "owner/repo", base, candidate, executionId: "1-1",
    sourceVector: [{ path: "repo", repository: "owner/repo", branch: "refs/heads/main", commit: base }] },
    async (key, value) => { objects.set(key, structuredClone(value)); }, async key => objects.get(key), "closure.json");
  await rm(source, { recursive: true });
  assert.equal(await materializeCandidate(structuredClone(retained.closure), restored, root), candidate);
  assert.equal(localGit(restored, ["rev-parse", "HEAD^"]), base);
  assert.equal(localGit(restored, ["show", "HEAD:file"]), "candidate");
  await assert.rejects(materializeCandidate({ ...retained.closure, sha256: "0".repeat(64) }, restored, root), /digest/);
});

for (const fault of ["none", "save", "read", "rejected", "lost", "opt-out"]) test(`freeze retains before source effect: ${fault}`, async t => {
  const root = await mkdtemp(join(tmpdir(), "freeze-")); t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo"), home = join(root, "home"), remote = join(root, "remote.git"); await mkdir(repo); await mkdir(remote);
  localGit(repo, ["init", "-qb", "main"]); localGit(remote, ["init", "--bare", "-q"]);
  localGit(repo, ["config", "user.name", "Fixture"]); localGit(repo, ["config", "user.email", "fixture@example.com"]);
  await writeFile(join(repo, "file"), "base"); localGit(repo, ["add", "."]); localGit(repo, ["commit", "-qm", "base"]);
  const base = localGit(repo, ["rev-parse", "HEAD"]), objects = new Map<string, any>(); let pushes = 0;
  const save = async (key: string, value: unknown) => {
    if (fault === "save" && key.endsWith("candidate-bundle.json")) throw Error("retention offline");
    objects.set(key, structuredClone(value));
  };
  const read = async (key: string) => fault === "read" && key.endsWith("candidate-bundle.json") ? null : objects.get(key);
  const github = { git: async (cwd: string, args: string[]) => {
    if (args[0] === "push") {
      pushes++; assert(objects.has("cycles/1/candidate-retention.json"));
      if (fault === "rejected") throw Error("rejected publication");
    }
    const result = localGit(cwd, args.map(value => value.startsWith("https://") ? remote : value));
    if (fault === "lost" && args[0] === "push") throw Error("lost acknowledgement");
    return result;
  } };
  const sources = new Sources(root, home, [{ path: "repo", repository: "owner/repo", branch: "refs/heads/main", commit: base }], github as any, true, fault);
  const binding = { schemaVersion: 2 as const, workspace: "fixture", workspace_ref: "fixture", thread: "closure", process: fault };
  const evidence = new ExecutionEvidence(binding, "1-1", async () => {}); t.after(() => evidence.close());
  const dev = new Development({ schemaVersion: 2, process: fault, thread: "closure", member: "repo", task: "Fixture", acceptanceCriteria: ["retention"], publishCandidate: fault !== "opt-out" }, sources, home, binding, "1-1", evidence, save, new AbortController().signal);
  dev.readResult = read; await dev.begin(); const task = sources.get("c1-implementer");
  await writeFile(join(sources.directory(task), "file"), "candidate");
  (dev as any).agents.set("implementer", { task, dir: home, closed: true, commands: [], result: { paths: ["file"], summary: "candidate", environment: { summary: "unchanged", declarationPaths: [] } } });
  if (["none", "opt-out"].includes(fault)) await dev.freeze(); else await assert.rejects(dev.freeze());
  assert.equal(pushes, ["save", "read", "opt-out"].includes(fault) ? 0 : 1);
  const original = dev.state.candidate; const count = pushes;
  await assert.rejects(dev.freeze()); assert.equal(pushes, count); assert.equal(dev.state.candidate, original);
  if (["lost", "rejected"].includes(fault)) {
    assert.equal(objects.get("cycles/1/candidate-bundle.json").candidate, original);
    const intent = objects.get("cycles/1/candidate-publication-intent.json");
    assert.equal((await observeCandidatePublication(github, repo, intent)).status, fault === "lost" ? "verified" : "uncertain");
    assert.equal(pushes, 1);
  }
});

test("publication observation is read-only and does not treat absence/access failure as retry permission", async () => {
  const intent = { repository: "owner/repo", branch: "agentic/process/task", candidate: "a".repeat(40) };
  for (const answer of ["", `${"b".repeat(40)}\tref`, "inaccessible"]) {
    const result = await observeCandidatePublication({ git: async (_cwd, args, _repo, write) => {
      assert.equal(args[0], "ls-remote"); assert.equal(write, false);
      if (answer === "inaccessible") throw Error("offline"); return answer;
    } }, "/fixture", intent);
    assert.equal(result.status, answer.startsWith("b") ? "conflict" : "uncertain");
  }
});
