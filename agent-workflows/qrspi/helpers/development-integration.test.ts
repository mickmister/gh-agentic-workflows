import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localGit } from "../../../packages/workflow-runtime/src/workspace-files.ts";
import { containsCommit, prepareDestinationMerge } from "./development.ts";

test("real Git mechanical preparation preserves clean and conflicted merge state until implementer resolution", async t => {
  const root = await mkdtemp(join(tmpdir(), "integration-merge-"));

  t.after(() => rm(root, { recursive: true, force: true }));

  for (const conflict of [false, true]) {
    const repo = join(root, String(conflict)), remote = `${repo}.git`;

    await mkdir(repo); await mkdir(remote);
    localGit(remote, ["init", "--bare", "--quiet"]);
    localGit(repo, ["init", "--quiet", "-b", "main"]);
    localGit(repo, ["config", "user.name", "Fixture"]); localGit(repo, ["config", "user.email", "fixture@example.com"]);

    const commit = (message: string) => { localGit(repo, ["add", "."]); localGit(repo, ["commit", "-qm", message]);

      return localGit(repo, ["rev-parse", "HEAD"]); };

    await writeFile(join(repo, "shared.txt"), "base\n"); const base = commit("base");

    localGit(repo, ["checkout", "-qb", "task"]);
    await writeFile(join(repo, "shared.txt"), "task\n"); const candidate = commit("task");

    localGit(repo, ["checkout", "-q", "main"]);
    await writeFile(join(repo, conflict ? "shared.txt" : "destination.txt"), "destination\n"); const destination = commit("destination");

    localGit(repo, ["push", "--quiet", remote, "main"]);
    localGit(repo, ["checkout", "-q", "task"]);
    assert.equal(containsCommit(repo, destination, candidate), false);
    assert.deepEqual(prepareDestinationMerge(repo, destination), conflict ? ["shared.txt"] : []);
    assert.equal(localGit(repo, ["rev-parse", "HEAD"]), candidate, "preparation never commits or grants approval");
    assert.equal(localGit(repo, ["rev-parse", "MERGE_HEAD"]), destination);

    if (conflict) await writeFile(join(repo, "shared.txt"), "task and destination: implementer resolution\n");

    const integrated = commit("implementer selected merge");

    assert.equal(localGit(repo, ["rev-list", "--parents", "-n", "1", integrated]), `${integrated} ${candidate} ${destination}`);
    assert(containsCommit(repo, base, integrated));
    localGit(repo, ["push", "--quiet", remote, `${integrated}:refs/heads/main`]);
    assert.equal(localGit(remote, ["rev-parse", "main"]), integrated);
    assert.throws(() => localGit(repo, ["push", "--quiet", remote, `${candidate}:refs/heads/main`]), "non-force publication rejects history loss");
    assert.equal(localGit(repo, ["rev-parse", "task"]), integrated, "rejected publication retains recoverable candidate");
  }
});
