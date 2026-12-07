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

for (const fault of ["none", "missing-reader", "save", "read", "tampered-read", "intent", "cancel", "rejected", "lost", "publication-readback", "receipt", "opt-out"]) test(`freeze retains before source effect: ${fault}`, async t => {
  const root = await mkdtemp(join(tmpdir(), "freeze-")); t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo"), home = join(root, "home"), remote = join(root, "remote.git"); await mkdir(repo); await mkdir(remote);
  localGit(repo, ["init", "-qb", "main"]); localGit(remote, ["init", "--bare", "-q"]);
  localGit(repo, ["config", "user.name", "Fixture"]); localGit(repo, ["config", "user.email", "fixture@example.com"]);
  await writeFile(join(repo, "file"), "base"); localGit(repo, ["add", "."]); localGit(repo, ["commit", "-qm", "base"]);
  const base = localGit(repo, ["rev-parse", "HEAD"]), objects = new Map<string, any>(); let pushes = 0;
  const cancellation = new AbortController();
  let retentionReadback = false;
  const save = async (key: string, value: unknown) => {
    if (fault === "save" && key.endsWith("candidate-bundle.json")) throw Error("retention offline");
    if (fault === "intent" && key.endsWith("candidate-publication-intent.json") ||
      fault === "receipt" && key.endsWith("candidate-publication.json")) throw Error("publication evidence offline");
    if (key !== "progress.json") assert(!objects.has(key), "No replay of immutable evidence");
    objects.set(key, structuredClone(value));
    if (fault === "cancel" && key.endsWith("candidate-publication-intent.json")) cancellation.abort(Error("Cancelled before push"));
  };
  const read = async (key: string) => {
    if (key.endsWith("candidate-bundle.json")) {
      if (fault === "read") return null;
      if (fault === "tampered-read") return { ...objects.get(key), executionId: "another-execution" };
      retentionReadback = true;
    }
    return objects.get(key);
  };
  const github = { git: async (cwd: string, args: string[]) => {
    if (args[0] === "push") {
      pushes++; assert(retentionReadback, "Private closure readback must precede the first push");
      assert(objects.has("cycles/1/candidate-retention.json"));
      assert(objects.has("cycles/1/candidate-publication-intent.json"));
      assert(!args.some(arg => arg.includes("force") || arg.startsWith("+")));
      if (fault === "rejected") throw Error("rejected publication");
    }
    const result = localGit(cwd, args.map(value => value.startsWith("https://") ? remote : value));
    if (fault === "lost" && args[0] === "push") throw Error("lost acknowledgement");
    return fault === "publication-readback" && args[0] === "ls-remote" ? "" : result;
  } };
  const sources = new Sources(root, home, [{ path: "repo", repository: "owner/repo", branch: "refs/heads/main", commit: base }], github as any, true, fault);
  const binding = { schemaVersion: 2 as const, workspace: "fixture", workspace_ref: "fixture", thread: "closure", process: fault };
  const evidence = new ExecutionEvidence(binding, "1-1", async () => {}); t.after(() => evidence.close());
  const dev = new Development({ schemaVersion: 2, process: fault, thread: "closure", member: "repo", task: "Fixture", acceptanceCriteria: ["retention"], publishCandidate: fault !== "opt-out" }, sources, home, binding, "1-1", evidence, save, cancellation.signal);
  if (fault !== "missing-reader") dev.readResult = read;
  await dev.begin(); const task = sources.get("c1-implementer");
  await writeFile(join(sources.directory(task), "file"), "candidate");
  (dev as any).agents.set("implementer", { task, dir: home, closed: true, commands: [], result: { paths: ["file"], summary: "candidate", environment: { summary: "unchanged", declarationPaths: [] } } });
  if (["none", "opt-out"].includes(fault)) {
    await dev.freeze();
    assert.equal(objects.get("progress.json").currentStep, "evaluate");
  } else {
    if (fault === "missing-reader") await assert.rejects(dev.freeze(), /Candidate retention requires durable readback capability/);
    else await assert.rejects(dev.freeze());
    assert.notEqual(objects.get("progress.json").currentStep, "evaluate");
    await assert.rejects(dev.allocate("reviewer-1"), fault === "cancel" ? /Cancelled/ : /Role order/);
    assert(!objects.has("cycles/1/candidate-publication.json"));
  }
  assert.equal(pushes, ["missing-reader", "save", "read", "tampered-read", "intent", "cancel", "opt-out"].includes(fault) ? 0 : 1);
  if (!["missing-reader", "save", "read", "tampered-read"].includes(fault)) {
    const retained = objects.get("cycles/1/candidate-retention.json");
    assert.equal(retained.candidate, dev.state.candidate);
    assert.equal(retained.reference, "cycles/1/candidate-bundle.json");
    assert.equal(objects.get(retained.reference).candidate, dev.state.candidate);
  }
  if (fault === "missing-reader") {
    assert(!objects.has("cycles/1/candidate-bundle.json"));
    assert(!objects.has("cycles/1/candidate-publication-intent.json"));
    assert(dev.state.candidate, "Frozen identity remains available without permission to replay");
  }
  const original = dev.state.candidate; const count = pushes;
  await assert.rejects(dev.freeze()); assert.equal(pushes, count); assert.equal(dev.state.candidate, original);
  if (["lost", "publication-readback", "receipt"].includes(fault))
    assert.equal(localGit(remote, ["rev-parse", `refs/heads/${task.branch}`]), original, "Original candidate survives failed publication observation");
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
