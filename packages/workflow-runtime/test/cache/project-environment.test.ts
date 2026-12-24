import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, rm, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Sources } from "../../../../agent-workflows/qrspi/helpers/source-tasks.ts";
import { localGit } from "../../src/workspace-files.ts";
import { environmentReport, environmentSources, workspaceSource, environmentGitEvidence, candidateDiff } from "../../../../agent-workflows/qrspi/helpers/project-environment.ts";

test("workspace discovery reads exact member pins without following symlinks or exposing writes", async () => {
  const root = await mkdtemp(join(tmpdir(), "project-environments-"));

  try {
    const members = [];

    for (const name of ["app", "library"]) {
      const directory = join(root, name);

      await mkdir(join(directory, "nested"), { recursive: true });
      localGit(directory, ["init", "-qb", "main"]);
      await writeFile(join(directory, "nested", "setup.sh"), "  pinned setup  \n\n");
      await writeFile(join(directory, ".env.secret"), "not exposed");
      await writeFile(join(directory, "large.txt"), "x".repeat(1_000_001));
      await symlink("nested/setup.sh", join(directory, "link"));
      localGit(directory, ["add", "."]);
      localGit(directory, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "initial"]);
      members.push({ path: name, repository: `any-owner/${name}`, branch: "refs/heads/main", commit: localGit(directory, ["rev-parse", "HEAD"]) });
      await writeFile(join(directory, "nested", "setup.sh"), "mutable checkout must not be read");
    }

    const sources = new Sources(root, root, members, {} as any, true, "fixture");
    const task = { id: "implementer", member: "app", base: members[0].commit, branch: "fixture" };
    const inventory = workspaceSource(sources, task, "members");

    assert(inventory.members);
    assert.equal(inventory.members.length, 2);
    assert.equal(inventory.selectedMember, "app");
    assert.equal(workspaceSource(sources, task, "read", { member: "library", path: "nested/setup.sh" }).text, "  pinned setup  \n\n");
    const entries = workspaceSource(sources, task, "list", { member: "library" }).entries;

    assert(entries);
    assert(!entries.some((entry: any) => entry.name.startsWith(".env")));
    assert.equal(entries.find((entry: any) => entry.name === "link")?.symlink, true);
    assert.equal(workspaceSource(sources, task, "list", { member: "library", path: "nested" }).entries?.[0].name, "setup.sh");

    for (const path of ["link", ".env.secret", "../app/nested/setup.sh", ".git/config", "large.txt", "nested"]) {
      assert.throws(() => workspaceSource(sources, task, "read", { member: "library", path }));
    }

    assert.throws(() => workspaceSource(sources, task, "read", { member: "unknown", path: "nested/setup.sh" }));
    assert.throws(() => workspaceSource(sources, task, "write", { member: "library", path: "setup.sh", content: "bad" }));
    assert.throws(() => workspaceSource(sources, task, "list", { member: "library", offset: -1 }));
    const changed = environmentSources(sources, { ...task, base: "a".repeat(40) });

    assert.equal(changed[0].commit, "a".repeat(40));
    assert.equal(changed[1].commit, members[1].commit);
    assert.equal(members[0].commit, task.base, "Candidate inventory must not mutate the captured vector");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("setup reports cannot attribute unchanged or unreturned declarations to the candidate", () => {
  assert.equal(environmentReport(undefined, []), null);
  const good = { summary: "Nix plus project service wrapper exercised", declarationPaths: ["scripts/check.sh"], limitations: ["No macOS runner"] };

  assert.deepEqual(environmentReport(good, ["scripts/check.sh"]), good);
  assert.throws(() => environmentReport(good, []));
  assert.throws(() => environmentReport({ ...good, limitations: "unknown" }, ["scripts/check.sh"]));
  assert.throws(() => environmentReport({ ...good, summary: " " }, ["scripts/check.sh"]));
  const maintenance = { disposition: "git", reason: "Recorded durable setup in the assigned repository" };

  assert.equal(environmentReport({ ...good, maintenance }, ["scripts/check.sh"])?.maintenance?.disposition, "git");
  assert.throws(() => environmentReport({ ...good, maintenance, declarationPaths: [] }, []));
  assert.throws(() => environmentReport({ ...good, maintenance, declarationPaths: ["scripts/check.sh", "scripts/check.sh"] }, ["scripts/check.sh"]));
  assert.throws(() => environmentReport({ ...good, maintenance: { disposition: "proposed", reason: "Retired S3 authoring" } }, ["scripts/check.sh"]));
});

test("Git setup evidence binds changes and deletions to immutable blobs, not dirty files or source claims", async () => {
  const root = await mkdtemp(join(tmpdir(), "git-environment-"));

  try {
    localGit(root, ["init", "-qb", "main"]);
    for (const name of ["flake.nix", "flake.lock", "removed.nix"]) await writeFile(join(root, name), "old");

    const commit = () => { localGit(root, ["add", "."]); localGit(root, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "setup"]);

      return localGit(root, ["rev-parse", "HEAD"]); };

    const base = commit();

    await writeFile(join(root, "flake.nix"), "new");
    await writeFile(join(root, "setup.sh"), "#!/bin/sh\nexit 0\n"); await chmod(join(root, "setup.sh"), 0o755);
    await rm(join(root, "removed.nix"));
    await symlink("flake.nix", join(root, "link.nix"));
    const candidate = commit();

    await writeFile(join(root, "flake.nix"), "uncommitted unrelated edit");
    const report = environmentReport({ summary: "Git setup", declarationPaths: ["flake.nix", "setup.sh", "removed.nix"], limitations: [],
      maintenance: { disposition: "git", reason: "Durable setup" } }, ["flake.nix", "setup.sh", "removed.nix"])!;
    const evidence = environmentGitEvidence(root, base, candidate, report)!;

    assert.deepEqual(evidence, { base, candidate, qualification: "git-source-only", declarations: [
      { path: "flake.nix", mode: "100644", blob: localGit(root, ["rev-parse", `${candidate}:flake.nix`]) },
      { path: "setup.sh", mode: "100755", blob: localGit(root, ["rev-parse", `${candidate}:setup.sh`]) },
      { path: "removed.nix", deleted: true },
    ] });

    for (const path of ["flake.lock", "missing.nix", "link.nix", "../escape", ".git/config"]) {
      assert.throws(() => environmentGitEvidence(root, base, candidate, { ...report, declarationPaths: [path] }));
    }

    assert.throws(() => environmentGitEvidence(root, candidate, base, report));
    const comparison = candidateDiff(root, base, candidate);

    assert(comparison.text.includes("+new"));
    assert(!comparison.text.includes("uncommitted unrelated edit"));
    assert.equal(comparison.base, base); assert.equal(comparison.candidate, candidate);
    for (const offset of [-1, 0.5, comparison.text.length + 1]) assert.throws(() => candidateDiff(root, base, candidate, offset));
    assert.equal(environmentGitEvidence(root, base, candidate, { ...report, maintenance: { disposition: "temporary", reason: "Task-local" } }), null);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("large comparison windows reconstruct the exact pinned diff including deletions", async () => {
  const root = await mkdtemp(join(tmpdir(), "candidate-diff-"));

  try {
    localGit(root, ["init", "-qb", "main"]);
    await writeFile(join(root, "removed.json"), JSON.stringify({ payload: "x".repeat(70000) }));
    localGit(root, ["add", "."]);
    localGit(root, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "base"]);
    const base = localGit(root, ["rev-parse", "HEAD"]);

    await rm(join(root, "removed.json")); localGit(root, ["add", "-u"]);
    localGit(root, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "remove"]);
    const candidate = localGit(root, ["rev-parse", "HEAD"]);
    let offset: number | null = 0, reconstructed = "", windows = 0;

    do { const part = candidateDiff(root, base, candidate, offset);

      assert(part.text.length <= 16000); reconstructed += part.text; offset = part.nextOffset; windows++; } while (offset !== null);

    assert(windows > 4); assert(reconstructed.includes("deleted file mode"));
    assert.equal(reconstructed, localGit(root, ["diff", "--no-ext-diff", "--no-textconv", base, candidate, "--"]));
    assert.throws(() => candidateDiff(root, "main", candidate));
  } finally { await rm(root, { recursive: true, force: true }); }
});
