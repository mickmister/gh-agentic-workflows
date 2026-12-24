import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localGit } from "../../../packages/workflow-runtime/src/workspace-files.ts";
import { Sources } from "./source-tasks.ts";
import { GitHub } from "../../../.github/integrations/workflows/github.ts";
import { developmentEvaluators, type DevelopmentProgress, type DevelopmentRequest } from "./development.ts";
import { deliverDevelopment } from "./development-delivery.ts";
import { finalizeDevelopmentInvocation, retainDevelopmentInvocationFailure, retainDevelopmentOutcome, readDevelopmentOutcome } from "./development-invocation.ts";

test("cancellation during Git authentication prevents launching the source write", async () => {
  const controller = new AbortController(), reason = Error("Cancelled during token preparation");
  const github = new GitHub();

  github.token = async () => { controller.abort(reason);

    return "fixture-token"; };

  await assert.rejects(github.git("/must-not-launch", ["push"], "owner/repo", true, controller.signal), error => error === reason);
});

async function fixture(t: any, reviewers: 2 | 3 = 2) {
  const root = await mkdtemp(join(tmpdir(), "development-delivery-"));

  t.after(() => rm(root, { recursive: true, force: true }));
  const remote = join(root, "remote.git"), repo = join(root, "repo"), home = join(root, "home");

  await mkdir(remote); await mkdir(repo);
  localGit(remote, ["init", "--bare", "--quiet"]); localGit(repo, ["init", "--quiet", "-b", "main"]);
  localGit(repo, ["config", "user.name", "Test"]); localGit(repo, ["config", "user.email", "test@example.com"]);
  await writeFile(join(repo, "source.txt"), "base\n"); localGit(repo, ["add", "."]); localGit(repo, ["commit", "--quiet", "-m", "base"]);
  const base = localGit(repo, ["rev-parse", "HEAD"]);

  localGit(repo, ["remote", "add", "origin", remote]); localGit(repo, ["push", "--quiet", "origin", "main"]);
  const objects = new Map<string, unknown>(), writes: string[] = [], pushes: string[][] = [], posts: unknown[] = [], prs: any[] = [];
  let losePush = false, rejectPush = false, losePost = false, failSave = false;
  const github = {
    git: async (dir: string, args: string[], repository: string, write = false) => {
      assert.equal(repository, "owner/repo");
      assert(args.includes("https://github.com/owner/repo.git"), "host binds the exact configured repository, not worker origin");
      const localArgs = args.map(arg => arg === "https://github.com/owner/repo.git" ? remote : arg);

      if (args[0] === "push") {
        assert.equal(write, true); pushes.push(args);
        const key = args.at(-1)!.includes(":refs/heads/main") ? "branch" : "candidate";

        assert(objects.has(`delivery/effects/${state.candidate}/r0/${key}/intent.json`), "durable intent precedes every push");
        assert(!args.some(arg => arg.includes("force") || arg.startsWith("+")));

        if (rejectPush) throw new Error("private rejection");

        const result = localGit(dir, localArgs);

        if (losePush) throw new Error("private transport response lost");

        return result;
      }

      return localGit(dir, localArgs);
    },
    token: async (repository: string, access: string) => {
      assert.equal(repository, "owner/repo"); assert.equal(access, "pull-request");

      return "PRIVATE";
    },
    api: async (_path: string, token: string, method = "GET", body?: any) => {
      assert.equal(token, "PRIVATE");

      if (method === "POST") {
        assert(objects.has(`delivery/effects/${state.candidate}/r0/pull-request/intent.json`)); posts.push(body);
        prs.push({ number: 42, state: "open", head: { sha: state.candidate, ref: task.branch, repo: { full_name: "owner/repo" } },
          base: { ref: "main", repo: { full_name: "owner/repo" } } });

        if (losePost) throw new Error("private lost response");

        return prs[0];
      }

      return prs;
    },
  } as unknown as GitHub;
  const sources = new Sources(root, home, [{ path: "repo", repository: "owner/repo", branch: "refs/heads/main", commit: base }], github, true, "delivery-test");
  const task = await sources.create("c1-implementer", "repo");
  const dir = sources.directory(task);

  await writeFile(join(dir, "source.txt"), "implemented\n"); localGit(dir, ["add", "."]);
  localGit(dir, ["commit", "--quiet", "-m", "implementation"]);
  const candidate = localGit(dir, ["rev-parse", "HEAD"]);
  const request: DevelopmentRequest = { schemaVersion: 2, process: "delivery-test", thread: "thread", member: "repo", task: "Test delivery", acceptanceCriteria: ["Exact candidate"], reviewers };
  const required = developmentEvaluators(request);
  const evaluations = required.map(role => ({ role, sessionId: role, candidate, approval: "approve", summary: "Approved", findings: [] })) as DevelopmentProgress["evaluations"];
  const state: DevelopmentProgress = { schemaVersion: 1, methodology: "implement-review-test", binding: { schemaVersion: 2, workspace: "workspace", workspace_ref: "workspace-ref", thread: "thread", process: "delivery-test" },
    executionId: "123-1", status: "accepted", cycle: 1, maxCycles: 4, currentStep: "candidate-accepted", nextStep: "deliver", candidate, evaluations,
    history: [{ cycle: 1, candidate, evaluations: structuredClone(evaluations), testsPassed: true }] };

  const save = async (key: string, value: unknown) => {
    if (failSave) throw new Error("durability unavailable");

    assert(!objects.has(key), "immutable journal objects"); writes.push(key); objects.set(key, structuredClone(value));
  };

  const read = async (key: string) => objects.get(key);
  const deliver = (mode?: "auto" | "pull-request") => deliverDevelopment(sources, task, state, read, save, mode, required);

  const advance = async () => {
    await writeFile(join(repo, "other.txt"), "parallel user work\n"); localGit(repo, ["add", "."]);
    localGit(repo, ["commit", "--quiet", "-m", "parallel"]); localGit(repo, ["push", "--quiet", "origin", "main"]);

    return localGit(repo, ["rev-parse", "HEAD"]);
  };

  return { root, remote, dir, base, candidate, task, state, sources, objects, writes, pushes, posts, prs, deliver, advance,
    options: (options: { losePush?: boolean; rejectPush?: boolean; losePost?: boolean; failSave?: boolean }) => {
      losePush = options.losePush ?? false; rejectPush = options.rejectPush ?? false; losePost = options.losePost ?? false; failSave = options.failSave ?? false;
    } };
}

test("approved candidate fast-forwards only the configured branch and retains a verified receipt", async t => {
  const f = await fixture(t), result = await f.deliver();

  assert.equal(result.status, "delivered");

  if (result.status !== "delivered") return;

  assert.equal(result.kind, "branch"); assert.equal(result.candidate, f.candidate);
  assert.equal(result.baseCommit, f.base); assert.deepEqual(result.commits, [f.candidate]); assert.equal(result.commitsPartial, false);
  assert.equal(localGit(f.remote, ["rev-parse", "refs/heads/main"]), f.candidate);
  assert.equal(f.posts.length, 0); assert.equal(f.pushes.length, 1);
  assert.deepEqual(await f.deliver(), result); assert.equal(f.pushes.length, 1);
});

test("production invocation boundary retains delivered effects when review, result persistence or final evidence closure fails", async t => {
  for (const stage of ["review-publication", "result-persistence", "evidence-close"] as const) {
    const f = await fixture(t), primary = Error(`Failure at ${stage}`), cleanup = Error("Later evidence cleanup error");
    let executions = 0, closes = 0;

    await assert.rejects(finalizeDevelopmentInvocation(async () => {
      executions++;
      const delivery = await f.deliver();

      assert.equal(delivery.status, "delivered");
      f.objects.set("delivery.json", delivery); f.objects.set("progress.json", structuredClone(f.state));

      if (stage !== "evidence-close") throw primary;

      f.objects.set("result.json", { status: "accepted", delivery });
    }, async () => { closes++;

      throw stage === "evidence-close" ? primary : cleanup; },
    error => {
      assert.equal(error, primary);

      return retainDevelopmentInvocationFailure(f.state.binding, f.state.executionId, async key => f.objects.get(key), async (key, value) => { f.objects.set(key, structuredClone(value)); });
    }), error => error === primary);
    assert.equal(executions, 1); assert.equal(closes, 1); assert.equal(f.pushes.length, 1);
    assert.equal(localGit(f.remote, ["rev-parse", "refs/heads/main"]), f.candidate);
    assert.equal((f.objects.get("progress.json") as any).status, "uncertain");
    const failure: any = f.objects.get("invocation-finalization-failure.json");

    assert.equal(failure.retainedDelivery.candidate, f.candidate);
    assert.equal(failure.retainedDelivery.status, "delivered");
    assert.equal(failure.supersedesProvisionalResult, "result.json");
    assert.equal(failure.admissionNotCompletionProof, true);
    assert(f.objects.has(failure.retainedDelivery.receipts[0]));
  }
});

test("a verified primary verdict survives report and evidence failures without replaying source effects", async t => {
  for (const verdict of ["accepted", "exhausted"] as const) for (const stage of ["review-publication", "result-persistence", "evidence-close"] as const) {
    const f = await fixture(t), error = Error("Downstream finalization failed");

    if (verdict === "exhausted") {
      f.state.status = "exhausted"; f.state.evaluations[0].approval = "reject";
      f.state.history[0].evaluations = structuredClone(f.state.evaluations);
    }

    const delivery = verdict === "accepted" ? await f.deliver() : { status: "blocked" as const, reason: "budget-exhausted", candidate: f.candidate, receipts: [] };
    const read = async (key: string) => f.objects.get(key);

    const save = async (key: string, value: unknown) => { f.objects.set(key, structuredClone(value)); };

    const contract = { executionId: f.state.executionId, status: verdict, candidate: f.candidate, delivery };
    let reports = 0;

    await assert.rejects(finalizeDevelopmentInvocation(async () => {
      f.objects.set("progress.json", structuredClone(f.state)); f.objects.set("delivery.json", delivery);
      await retainDevelopmentOutcome(f.state, delivery, contract, read, save);
      reports++;

      if (stage !== "evidence-close") throw error;

      f.objects.set("result.json", { ...structuredClone(f.state), report: { version: "report" }, review: { pin: { version: "request" } } });
    }, async () => { if (stage === "evidence-close") throw error; }, (reason, phase) => {
      assert.equal(reason, error);

      return retainDevelopmentInvocationFailure(f.state.binding, f.state.executionId, read, save, phase);
    }), reason => reason === error);
    const primary = await readDevelopmentOutcome(f.state.binding, f.state.executionId, read);

    assert.equal(primary!.state.status, verdict); assert.deepEqual(primary!.delivery, delivery);
    assert.equal((await read("progress.json") as any).status, verdict);
    const failure: any = await read("invocation-finalization-failure.json");

    assert.equal(failure.status, "failed"); assert.equal(failure.primaryOutcome.status, verdict);
    assert.equal(failure.supersedesPrimaryOutcome, false);
    assert.equal(failure.reporting, stage === "evidence-close" ? "published" : "incomplete");
    assert.equal(failure.stage, stage === "evidence-close" ? "evidence-close" : "operation");
    assert.equal(reports, 1); assert.equal(f.pushes.length, verdict === "accepted" ? 1 : 0);

    if (verdict === "accepted") assert.equal(localGit(f.remote, ["rev-parse", "refs/heads/main"]), f.candidate);
  }
});

test("three reviewers and tester deliver the exact accepted candidate through PR delivery", async t => {
  const f = await fixture(t, 3), result = await f.deliver("pull-request");

  assert.equal(result.status, "delivered");
  assert.equal(f.state.evaluations.length, 4);
  assert.equal(f.posts.length, 1);
  assert.equal(localGit(f.remote, ["rev-parse", `refs/heads/${f.task.branch}`]), f.candidate);
  assert.equal(localGit(f.remote, ["rev-parse", "refs/heads/main"]), f.base);
  assert.deepEqual(await f.deliver("pull-request"), result);
  assert.equal(f.posts.length, 1); assert.equal(f.pushes.length, 1);
});

test("configured approvals reject missing, duplicate, stale and rejected receipts before any effect", async t => {
  for (const defect of ["missing", "duplicate-role", "duplicate-session", "stale", "reject", "history", "checks", "status", "failed-role", "unfinished-role"] as const) {
    const f = await fixture(t, 3);

    if (defect === "missing") f.state.evaluations.pop();

    if (defect === "duplicate-role") f.state.evaluations[2].role = "reviewer-1";

    if (defect === "duplicate-session") f.state.evaluations[2].sessionId = f.state.evaluations[0].sessionId;

    if (defect === "stale") f.state.evaluations[2].candidate = f.base;

    if (defect === "reject") f.state.evaluations[2].approval = "reject";

    if (defect === "checks") f.state.history[0].testsPassed = false;

    if (defect === "status") f.state.status = "exhausted";

    if (defect === "failed-role" || defect === "unfinished-role") {
      f.state.roles = f.state.evaluations.map(value => ({ role: value.role, status: "completed" }));
      f.state.roles[0].status = defect === "failed-role" ? "failed" : "result-recorded";
    }

    if (defect !== "history") f.state.history[0].evaluations = structuredClone(f.state.evaluations);
    else f.state.history[0].evaluations[2].summary = "different retained evaluation";

    assert.equal((await f.deliver()).status, "blocked", defect);
    assert.equal(f.pushes.length, 0, defect); assert.equal(f.posts.length, 0, defect);
  }
});

test("a lost push response reconciles to the exact remote commit without another push", async t => {
  const f = await fixture(t);

  f.options({ losePush: true });
  assert.equal((await f.deliver()).status, "delivered");
  assert.equal((f.objects.get(`delivery/effects/${f.state.candidate}/r0/branch/receipt.json`) as any).reconciled, true);
  await f.deliver(); assert.equal(f.pushes.length, 1);
});

test("unconfirmed integration never retries or changes route to a PR", async t => {
  const f = await fixture(t);

  f.options({ rejectPush: true });
  assert.equal((await f.deliver()).status, "blocked"); await f.advance();
  f.options({}); assert.equal((await f.deliver()).status, "blocked");
  assert.equal(f.pushes.length, 1); assert.equal(f.posts.length, 0);
  assert(!f.objects.has(`delivery/effects/${f.state.candidate}/r0/candidate/intent.json`));
});

test("a moved configured branch blocks both routes and retains the accepted task branch", async t => {
  const f = await fixture(t), parallel = await f.advance();

  for (const mode of ["auto", "pull-request"] as const) {
    const result = await f.deliver(mode);

    assert.equal(result.status, "blocked");
    assert.equal(result.status === "blocked" && result.reason, "destination-moved-integration-required");
  }

  assert.equal(localGit(f.remote, ["rev-parse", "refs/heads/main"]), parallel);
  assert.equal(localGit(f.dir, ["rev-parse", f.task.branch]), f.candidate);
  assert.equal(f.posts.length, 0); assert.equal(f.pushes.length, 0);
});

test("explicit PR delivery preserves the configured branch even when fast-forward is possible", async t => {
  const f = await fixture(t), result = await f.deliver("pull-request");

  assert.equal(result.status, "delivered");

  if (result.status !== "delivered") return;

  assert.equal(result.kind, "pull-request");
  assert.equal(localGit(f.remote, ["rev-parse", "refs/heads/main"]), f.base);
  assert(!f.objects.has(`delivery/effects/${f.state.candidate}/r0/branch/intent.json`));
});

test("a PR for another candidate or repository is not delivery proof", async t => {
  const f = await fixture(t);

  await f.deliver("pull-request");
  f.objects.delete(`delivery/effects/${f.state.candidate}/r0/pull-request/receipt.json`);
  f.prs[0].head.sha = f.base;
  assert.equal((await f.deliver()).status, "blocked");
  f.prs[0].head.sha = f.candidate; f.prs[0].base.repo.full_name = "other/repo";
  assert.equal((await f.deliver()).status, "blocked"); assert.equal(f.posts.length, 1);
});

test("a retained uncertain PR intent reconciles read-only and never creates another PR", async t => {
  const f = await fixture(t);

  await f.deliver("pull-request");
  f.objects.delete(`delivery/effects/${f.state.candidate}/r0/pull-request/receipt.json`); f.prs.length = 0;
  const result = await f.deliver("pull-request");

  assert.equal(result.status, "blocked");
  assert.equal(f.posts.length, 1); assert.equal(f.pushes.length, 1);
});

test("no delivery effect is attempted when journal persistence fails", async t => {
  const f = await fixture(t);

  f.options({ failSave: true });
  await assert.rejects(f.deliver(), /durability unavailable/); assert.equal(f.pushes.length, 0); assert.equal(f.posts.length, 0);
});

test("missing checks, wrong candidate decisions and unchanged source cannot be delivered", async t => {
  const f = await fixture(t);

  f.state.history[0].testsPassed = false; assert.equal((await f.deliver()).status, "blocked");
  f.state.history[0].testsPassed = true; f.state.evaluations[0].candidate = f.base;
  assert.equal((await f.deliver()).status, "blocked");
  f.state.evaluations[0].candidate = f.candidate;
  f.sources.members[0].commit = f.candidate;
  assert.deepEqual(await f.deliver(), { status: "blocked", reason: "no-source-change", candidate: f.candidate, receipts: [] });
  assert.equal(f.pushes.length, 0); assert.equal(f.posts.length, 0);
});

test("a dirty candidate or a changed intent binding prevents publication", async t => {
  const f = await fixture(t);

  await writeFile(join(f.dir, "source.txt"), "unreviewed\n");
  await assert.rejects(f.deliver(), /exact clean approved candidate/);
  localGit(f.dir, ["checkout", "--", "source.txt"]); await f.deliver();
  f.state.executionId = "456-1";
  await assert.rejects(f.deliver(), /intent binding changed/); assert.equal(f.pushes.length, 1);
});
