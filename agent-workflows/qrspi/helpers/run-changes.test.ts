import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { sourceChanges } from "./run-changes.ts";
import { indexDevelopment, updateRunIndex } from "./run-index.ts";

test("source summary is the net pinned delta across commits and retains binary, deleted and unusual paths", async () => {
  const root = await mkdtemp(join(tmpdir(), "run-changes-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();

  const commit = () => { git("add", "."); git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", "fixture");

    return git("rev-parse", "HEAD"); };

  try {
    git("init", "-q"); await writeFile(join(root, "original.txt"), "one\ntwo\n"); const base = commit();

    await writeFile(join(root, "original.txt"), "one\ntemporary\n"); commit();
    await writeFile(join(root, "original.txt"), "one\ntwo\n"); await rename(join(root, "original.txt"), join(root, "renamed\tfile.txt"));
    await writeFile(join(root, "binary.bin"), Buffer.from([0, 1, 2])); const candidate = commit();
    const summary = sourceChanges(root, "owner/repo", base, candidate);

    assert.equal(summary.commits.length, 2); assert.equal(summary.fileCount, 3);
    assert.equal(summary.additions, 2); assert.equal(summary.deletions, 2);
    assert.equal(summary.files.find(f => f.path === "binary.bin")?.binary, true);
    assert.equal(summary.files.find(f => f.path === "original.txt")?.status, "D");
     assert(summary.files.some(f => f.path === "renamed\tfile.txt")); assert(summary.patch?.includes("diff --git"));
     await writeFile(join(root, "large.txt"), "a long line retained in the source comparison\n".repeat(100000));
     const large = sourceChanges(root, "owner/repo", base, commit());

     assert.equal(large.additions, 100002); assert.equal(large.patch, undefined);
     assert.match(large.patchUnavailable!, /exceeds 2 MB/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("run discovery is identity-bound, published before completion and compactly updated without changing authority", async () => {
  const values = new Map<string, any>();
  const store = { read: async (key: string) => values.has(key) ? { value: values.get(key) } : undefined, put: async (key: string, value: any) => { values.set(key, structuredClone(value)); } };
  const identity = { binding: { schemaVersion: 2, workspace: "work", workspace_ref: `ws-${"a".repeat(32)}`, thread: "thread", process: "process" }, executionId: "123-1", engineSha: "b".repeat(40), request: { task: "Do the actual task" } };
  const key = await indexDevelopment(store as never, identity, "owner/engine", "2026-12-01T00:00:00Z");

  assert.equal(values.get(key).task, "Do the actual task"); assert(!values.get(key).result);
  await updateRunIndex(store as never, key, "cycles/1/changes.json", { repository: "owner/source", base: "c".repeat(40), candidate: "d".repeat(40), fileCount: 2, additions: 5, deletions: 3, commits: ["d".repeat(40)], patch: "private patch must not enter compact index" });
  assert.equal(values.get(key).changes.fileCount, 2); assert(!JSON.stringify(values.get(key)).includes("private patch"));
  await updateRunIndex(store as never, key, "result.json", { resultContract: { status: "accepted", delivery: { status: "delivered", commits: Array(1000).fill("x".repeat(40)) }, analysis: "pending" }, reportUrl: "https://example.test/#/reviews/exact" });
  await updateRunIndex(store as never, key, "analysis/status.json", { state: "complete" });
  assert.equal(values.get(key).result.analysis, "complete"); assert(JSON.stringify(values.get(key)).length < 3000);
  assert.equal(values.get(key).executionId, "123-1");
});
