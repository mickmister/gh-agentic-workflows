import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, rm, readdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { localGit } from "../../../packages/workflow-runtime/src/workspace-files.ts";
import { snapshotCandidate, reviewCandidate } from "./local-candidate-review.ts";

test("candidate review freezes tracked edits and new files without following source escapes", async () => {
  const root = await mkdtemp(join(tmpdir(), "candidate-snapshot-")), repo = join(root, "repo");

  await mkdir(repo);

  try {
    localGit(repo, ["init", "-q"]); await writeFile(join(repo, "source.ts"), "original"); localGit(repo, ["add", "."]);
    localGit(repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "fixture"]);
    const base = localGit(repo, ["rev-parse", "HEAD"]);

    await writeFile(join(repo, "source.ts"), "candidate"); await writeFile(join(repo, "new.ts"), "new source");
    await writeFile(join(root, "private"), "must not enter packet"); await symlink(join(root, "private"), join(repo, "escaped"));
    const first = await snapshotCandidate(repo, base), second = await snapshotCandidate(repo, base);

    assert.equal(first.digest, second.digest); assert.match(first.diff, /candidate/); assert.equal(first.files["new.ts"], "new source");
    assert(first.unavailable.includes("escaped")); assert(!JSON.stringify(first.files).includes("must not enter packet"));
    await writeFile(join(repo, "source.ts"), "later mutation"); assert.equal(first.files["source.ts"], "candidate");
    assert.notEqual((await snapshotCandidate(repo, base)).digest, first.digest);
    assert.equal(localGit(repo, ["rev-parse", "HEAD"]), base);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("private review output rejects dot-prefixed descendants and symlinked in-repository parents before writing", async () => {
  const root = await mkdtemp(join(tmpdir(), "candidate-boundary-")), repo = join(root, "repo");

  await mkdir(repo);

  try {
    await symlink(repo, join(root, "outside-link"));

    for (const output of [repo, join(repo, "..review"), join(root, "outside-link", "review")]) {
      await assert.rejects(reviewCandidate(repo, "unused", output), /outside candidate source/);
    }

    assert.deepEqual(await readdir(repo), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});
