import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Development } from "./development.ts";
import { Sources } from "./source-tasks.ts";
import { ExecutionEvidence } from "./execution-evidence.ts";
import { localGit } from "../../../packages/workflow-runtime/src/workspace-files.ts";

test("standalone freeze retains and reads back source independently before Git publication or review", async t => {
  for (const fault of ["none", "intent", "cancel", "lost-response", "readback", "receipt", "opt-out", "bundle-write", "bundle-readback"]) {
    const root = await mkdtemp(join(tmpdir(), "development-retention-"));

    t.after(() => rm(root, { recursive: true, force: true }));
    const repo = join(root, "repo"), remote = join(root, "remote.git"), home = join(root, "home");

    await mkdir(repo); await mkdir(remote);
    localGit(remote, ["init", "--bare", "--quiet"]); localGit(repo, ["init", "--quiet", "-b", "main"]);
    localGit(repo, ["config", "user.name", "Fixture"]); localGit(repo, ["config", "user.email", "fixture@example.com"]);
    await writeFile(join(repo, "source.txt"), "base\n"); localGit(repo, ["add", "."]); localGit(repo, ["commit", "-qm", "base"]);
    const base = localGit(repo, ["rev-parse", "HEAD"]), objects = new Map<string, any>(), cancellation = new AbortController();
    let pushes = 0, reads = 0;

    const save = async (key: string, value: unknown) => {
      if (key.endsWith("candidate-publication-intent.json") && fault === "intent" || key.endsWith("candidate-publication.json") && fault === "receipt") throw Error("Persistence failed");

      if (key.endsWith("candidate-bundle.json") && fault === "bundle-write") throw Error("Retention failed");

      if (key !== "progress.json") assert(!objects.has(key), "No replay of immutable evidence");

      objects.set(key, structuredClone(value));

      if (fault === "cancel" && key.endsWith("candidate-publication-intent.json")) cancellation.abort(Error("Cancelled before candidate push"));
    };

    const github = { git: async (cwd: string, args: string[], repository: string, write = false, signal?: AbortSignal) => {
      signal?.throwIfAborted(); assert.equal(repository, "owner/repo"); assert.equal(args[1], "https://github.com/owner/repo.git");

      if (args[0] === "push") {
        assert(write); pushes++; assert(objects.has("cycles/1/candidate-publication-intent.json"));
        assert(objects.has("cycles/1/candidate-bundle.json"), "Source retained before the first publication effect");
        assert(!args.some(arg => arg.includes("force") || arg.startsWith("+")));
      } else { assert.equal(args[0], "ls-remote"); reads++; }

      const result = localGit(cwd, args.map(arg => arg === "https://github.com/owner/repo.git" ? remote : arg));

      if (args[0] === "push" && fault === "lost-response") throw Error("Lost push response");

      return args[0] === "ls-remote" && fault === "readback" ? "" : result;
    } };
    const sources = new Sources(root, home, [{ path: "repo", repository: "owner/repo", branch: "refs/heads/main", commit: base }], github as any, true, fault);
    const binding = { schemaVersion: 2 as const, workspace: "fixture", workspace_ref: "fixture-ref", thread: "retention", process: fault };
    const evidence = new ExecutionEvidence(binding, "1-1", async () => {});

    t.after(() => evidence.close());
    const development = new Development({ schemaVersion: 2, process: fault, thread: "retention", member: "repo", task: "Retain before review", acceptanceCriteria: ["Exact remote pin"], publishCandidate: fault !== "opt-out" }, sources, home, binding, "1-1", evidence, save, cancellation.signal);

    development.readResult = async key => {
      const value = objects.get(key);

      return fault === "bundle-readback" && key.endsWith("candidate-bundle.json") ? { ...value, bundleBase64: "corrupt" } : structuredClone(value);
    };

    await development.begin();
    const task = sources.get("c1-implementer"), directory = sources.directory(task);

    await writeFile(join(directory, "source.txt"), "candidate\n");
    // Simulate the settled implementer boundary; production freeze performs the
    // actual commit, publication, readback and evaluator-order checks below.
    (development as any).agents.set("implementer", { task, dir: home, closed: true, commands: [], result: { paths: ["source.txt"], summary: "Candidate", environment: { summary: "No setup changes", declarationPaths: [] } } });

    if (["none", "opt-out"].includes(fault)) {
      const { candidate } = await development.freeze();

      assert.equal(objects.get("progress.json").currentStep, "evaluate");

      if (fault === "none") {
        assert.equal(localGit(remote, ["rev-parse", `refs/heads/${task.branch}`]), candidate);
        assert.equal(pushes, 1); assert.equal(reads, 1); assert(objects.get("cycles/1/candidate-publication.json").verified);
        assert(objects.has("cycles/1/candidate-bundle.json"));
      } else { assert.equal(pushes, 0); assert(objects.has("cycles/1/candidate-bundle.json")); }
    } else {
      await assert.rejects(development.freeze());
      assert.notEqual(objects.get("progress.json").currentStep, "evaluate");
      await assert.rejects(development.allocate("reviewer-1"), fault === "cancel" ? /Cancelled/ : /Role order/);
      const before = pushes;

      await assert.rejects(development.freeze()); assert.equal(pushes, before, "Failed freeze cannot blindly push again");
      assert.equal(pushes, ["intent", "cancel", "bundle-write", "bundle-readback"].includes(fault) ? 0 : 1);

      if (pushes) assert.equal(localGit(remote, ["rev-parse", `refs/heads/${task.branch}`]), development.state.candidate, "Known or uncertain source remains recoverable in Git");

      assert(!objects.has("cycles/1/candidate-publication.json"));
    }

    if (!["bundle-write", "bundle-readback"].includes(fault)) {
      // Recover using only the original base and the retained bundle, not the
      // implementation checkout or a successful candidate publication.
      const record = objects.get("cycles/1/candidate-bundle.json"), restored = join(root, "restored"), bundle = join(root, "retained.bundle");

      assert.equal(record.executionId, "1-1"); assert.equal(record.repository, "owner/repo");
      assert.equal(record.base, base); assert.equal(record.candidate, development.state.candidate);
      localGit(root, ["clone", "--quiet", "--no-local", "--single-branch", "--branch", "main", repo, restored]);
      await writeFile(bundle, Buffer.from(record.bundleBase64, "base64"));
      localGit(restored, ["bundle", "verify", bundle]);
      localGit(restored, ["fetch", "--quiet", bundle, `refs/heads/${task.branch}`]);
      assert.equal(localGit(restored, ["rev-parse", "FETCH_HEAD"]), record.candidate);
      assert.equal(localGit(restored, ["show", "FETCH_HEAD:source.txt"]), "candidate");
    }
  }
});
