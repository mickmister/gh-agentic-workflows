import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { localGit } from "../../../packages/workflow-runtime/src/workspace-files.ts";
import { caseIds, gitFaultFixture, inspectContext, inspectExecutionContext, inspectObservation, qualify, requiredFacts, requiredReceipts,
  type QualificationContext, type QualificationTarget, type Observation } from "../../../agent-workflows/qrspi/helpers/parallel-recovery-fixtures.ts";

test("SELF ONLY PR-01/02: immutable retention readback restores exact commit/tree in fresh Git process", async t => {
  const f = await gitFaultFixture();

  t.after(f.close);
  const receipt = await f.retain();

  assert.equal(f.pushAttempts, 0); assert(receipt.bytes > 0); assert.equal(receipt.sha256.length, 64);
  assert.deepEqual(await f.retain(), receipt); assert.equal(f.storage.writes, 1);
  const fresh = await f.restore(receipt);

  assert.equal(localGit(fresh, ["show", "HEAD:source.txt"]), "candidate");
  f.push(); assert.equal(f.remoteHead(), f.candidate); assert.equal(f.pushAttempts, 1);
  await writeFile(resolve(f.storage.directory, receipt.key), "corrupted");
  await assert.rejects(f.storage.read(receipt), /Expected values/);
});

test("SELF ONLY PR-03: storage failure precedes effects; uncertain persistence is read back", async t => {
  const f = await gitFaultFixture();

  t.after(f.close);
  f.storage.fault = "before-write";
  await assert.rejects(f.retain(), /retention failure/);
  assert.equal(f.storage.writes, 0); assert.equal(f.pushAttempts, 0); assert.equal(f.remoteHead(), "");
  f.storage.fault = "after-write";
  await assert.rejects(f.retain(), /acknowledgement loss/);
  const receipt = f.storage.receipts.get("candidate-bundle")!;

  assert((await f.storage.read(receipt)).length > 0); assert.equal(f.storage.writes, 1);
  assert.equal(f.pushAttempts, 0);
});

test("SELF ONLY PR-04: actual Git hook rejection yields retained redacted status and stderr", async t => {
  const f = await gitFaultFixture();

  t.after(f.close);
  const { receipt, diagnostic } = await f.rejectPush();

  assert.equal(diagnostic.status, 1); assert.match(diagnostic.stderr, /protected ref/);
  assert(!JSON.stringify(diagnostic).includes("fixture-secret"));
  assert(!JSON.stringify(diagnostic).includes("user:password"));
  assert.deepEqual(JSON.parse((await f.storage.read(receipt)).toString()), JSON.parse(JSON.stringify(diagnostic)));
  assert.equal(f.remoteHead(), ""); assert.equal(f.pushAttempts, 1);
});

test("SELF ONLY PR-05: actual remote readback after injected push ack loss needs no second push", async t => {
  const f = await gitFaultFixture();

  t.after(f.close);
  const receipt = await f.retain();

  assert.throws(() => f.push(true), /acknowledgement loss/);
  assert.equal(f.remoteHead(), f.candidate); assert.equal(f.pushAttempts, 1);
  assert((await f.storage.read(receipt)).length > 0);
  // This establishes the fault fixture, not production reconciliation authority.
});

test("SELF ONLY PR-06: conflicting remote ref rejects non-fast-forward and preserves both objects", async t => {
  const f = await gitFaultFixture();

  t.after(f.close);
  f.push();
  localGit(f.repo, ["checkout", "-q", "--detach", f.base]);
  await writeFile(resolve(f.repo, "source.txt"), "conflicting candidate\n");
  localGit(f.repo, ["add", "."]); localGit(f.repo, ["commit", "-qm", "conflict"]);
  const conflict = localGit(f.repo, ["rev-parse", "HEAD"]);

  assert.throws(() => localGit(f.repo, ["push", "--quiet", f.remote, `${conflict}:refs/heads/candidate`]));
  assert.equal(f.remoteHead(), f.candidate); assert.equal(localGit(f.repo, ["rev-parse", "HEAD"]), conflict);
});

test("SELF ONLY: missing integrated target is explicitly NOT QUALIFIED for every case", async () => {
  const rows = await qualify();

  assert.deepEqual(rows.map(r => r.id), [...caseIds]);
  assert(rows.every(r => r.status === "NOT QUALIFIED" && r.receipts.length === 0));
});

test("SELF ONLY: acceptance oracle rejects wrong pins, missing receipts and every incorrect effect/state fact", () => {
  const context = { candidate: "a".repeat(40) } as QualificationContext;

  for (const id of caseIds) {
    // Synthetic data tests ONLY the oracle. It is never emitted as target evidence.
    const observation: Observation = { candidate: context.candidate, facts: structuredClone(requiredFacts[id]),
      receipts: requiredReceipts[id].map(kind => ({ kind, reference: "self-test-only" })) };

    inspectObservation(id, context, observation);
    assert.throws(() => inspectObservation(id, context, { ...observation, candidate: "b".repeat(40) }));
    for (const kind of requiredReceipts[id]) assert.throws(() => inspectObservation(id, context,
      { ...observation, receipts: observation.receipts.filter(r => r.kind !== kind) }));

    for (const key of Object.keys(requiredFacts[id])) {
      const facts = { ...observation.facts };

      delete facts[key];
      assert.throws(() => inspectObservation(id, context, { ...observation, facts }));
    }
  }
});

// Hard-coded regression assertions are intentionally independent of the exported
// requirements: deleting a requirement must break these tests, not shrink coverage.
for (const [id, faults, missingReceipts] of [
  ["PR-05", [
    { implementationsAfterReconcile: 2 }, { publicationsAfterReconcile: 2 },
    { implementationsBeforeReconcile: undefined }, { publicationsBeforeReconcile: undefined },
    { originalResultIdentityUnchanged: false },
  ], ["before-reconciliation", "after-reconciliation"]],
  ["PR-08", [
    { sameKeyChangedPayloadRejected: undefined }, { changedKeySameIntentRejected: undefined },
    { sameKeyChangedPayloadRejected: false }, { changedKeySameIntentRejected: false },
    { originalResultIdentityUnchanged: false }, { originalStateUnchanged: false },
    { effectsAfterPayloadConflict: 2 }, { effectsAfterKeyConflict: 2 },
  ], ["same-key-payload-conflict", "changed-key-intent-conflict", "state-after-payload-conflict", "state-after-key-conflict"]],
  ["PR-15", [
    { invalidDeclarationReceipts: 1 }, { sealsBeforeInvalid: 1 }, { sealsAfterInvalid: 1 },
    { effectsBeforeInvalid: 1 }, { effectsAfterInvalid: 1 }, { authorityRemainsOpenAfterInvalid: false },
    { sealsAfterCorrection: 2 }, { successfulResultReceipts: 2 },
    { resultIdentityUnchanged: false }, { sameAuthorizedInvocation: false },
  ], ["before-invalid-declaration", "after-invalid-declaration", "after-correction"]],
] as const) {
  test(`SELF ONLY ${id}: incomplete conflicts, duplicate effects or premature seal cannot qualify`, () => {
    const context = { candidate: "a".repeat(40) } as QualificationContext;
    const observation: Observation = { candidate: context.candidate, facts: structuredClone(requiredFacts[id]),
      receipts: requiredReceipts[id].map(kind => ({ kind, reference: "oracle-only-not-target-evidence" })) };

    inspectObservation(id, context, observation);
    for (const fault of faults) assert.throws(() => inspectObservation(id, context,
      { ...observation, facts: { ...observation.facts, ...fault } }), JSON.stringify(fault));
    for (const kind of missingReceipts) assert.throws(() => inspectObservation(id, context,
      { ...observation, receipts: observation.receipts.filter(r => r.kind !== kind) }), kind);
  });
}

test("SELF ONLY: exact merge context gates acceptance; uncertain failure stops effects and closes target", async t => {
  const f = await gitFaultFixture();

  t.after(f.close);
  localGit(f.repo, ["checkout", "-qb", "destination", f.base]);
  await writeFile(resolve(f.repo, "destination.txt"), "destination\n");
  await mkdir(resolve(f.repo, "agent-workflows/qrspi/helpers"), { recursive: true });
  await writeFile(resolve(f.repo, "agent-workflows/qrspi/helpers/parallel-recovery-fixtures.ts"), "// fixture candidate harness\n");
  localGit(f.repo, ["add", "."]); localGit(f.repo, ["commit", "-qm", "destination"]);
  const destination = localGit(f.repo, ["rev-parse", "HEAD"]);

  localGit(f.repo, ["checkout", "-q", "main"]);
  localGit(f.repo, ["merge", "--no-ff", "-qm", "fixture integration", destination]);
  const candidate = localGit(f.repo, ["rev-parse", "HEAD"]), tree = localGit(f.repo, ["rev-parse", "HEAD^{tree}"]);
  const context: QualificationContext = { runtime: f.base, definition: f.base, sourceBase: f.base,
    acceptedA: f.candidate, acceptedB: destination, candidate, tree, parents: [f.candidate, destination], repository: f.repo,
    reviews: ["reviewer-1", "reviewer-2"].map(role => ({ role: role as "reviewer-1" | "reviewer-2", candidate, tree, receipt: "self-test-only" })),
    verification: { candidate, tree, commands: [["fixture-check"]], exitCodes: [0], receipt: "self-test-only" } };

  inspectContext(context);
  // The candidate object alone is insufficient: reject another HEAD and dirty source.
  localGit(f.repo, ["checkout", "-q", "--detach", f.candidate]);
  assert.throws(() => inspectContext(context), /checkout HEAD/);
  localGit(f.repo, ["checkout", "-q", "--detach", candidate]);
  await writeFile(resolve(f.repo, "source.txt"), "modified production source\n");
  assert.throws(() => inspectContext(context), /checkout must be clean/);
  localGit(f.repo, ["add", "source.txt"]);
  assert.throws(() => inspectContext(context), /checkout must be clean/);
  localGit(f.repo, ["restore", "--source=HEAD", "--staged", "--worktree", "source.txt"]);
  await writeFile(resolve(f.repo, "untracked-source.ts"), "export {};\n");
  assert.throws(() => inspectContext(context), /checkout must be clean/);
  await rm(resolve(f.repo, "untracked-source.ts"));
  inspectContext(context);
  assert.throws(() => inspectExecutionContext(context), /execution cwd/);
  const cwd = process.cwd();

  try {
    process.chdir(f.repo);
    // Even the correct cwd cannot legitimize a harness imported from another checkout.
    assert.throws(() => inspectExecutionContext(context), /exact candidate checkout/);
  } finally { process.chdir(cwd); }

  assert.throws(() => inspectContext({ ...context, parents: [...context.parents].reverse() }));
  assert.throws(() => inspectContext({ ...context, reviews: context.reviews.map(r => ({ ...r, candidate: f.candidate })) }));
  assert.throws(() => inspectContext({ ...context, verification: { ...context.verification, exitCodes: [1] } }));
  let calls = 0, closes = 0;
  const target: QualificationTarget = { runCase: async () => { calls++;

      throw Error("uncertain persistence"); }, close: async () => { closes++; } };
  const rows = await qualify(context, target);

  assert.equal(calls, 1); assert.equal(closes, 1); assert.equal(rows.length, caseIds.length);
  assert(rows.every(r => r.status === "NOT QUALIFIED")); assert.match(rows[0].reason, /uncertain persistence/);
  await assert.rejects(qualify({ ...context, tree: f.tree }, target));
  assert.equal(calls, 1); assert.equal(closes, 2);
});

// Explicit opt-in only. Baseline tests neither dispatch a workflow nor manufacture
// service verdicts. Adapter is separately authored/reviewed against accepted heads.
if (process.env.PARALLEL_RECOVERY_CONTEXT || process.env.PARALLEL_RECOVERY_ADAPTER) {
  test("FINAL TARGET: exact integrated candidate qualification (all rows required)", async t => {
    const contextPath = process.env.PARALLEL_RECOVERY_CONTEXT, adapterPath = process.env.PARALLEL_RECOVERY_ADAPTER;

    assert(contextPath && adapterPath, "Supply both context JSON and actual target adapter");
    const context = JSON.parse(await readFile(contextPath, "utf8")) as QualificationContext;

    inspectExecutionContext(context); // Bind source/execution before importing the effect-capable adapter.
    const adapter = await import(pathToFileURL(resolve(adapterPath)).href) as {
      createTarget(context: QualificationContext): Promise<QualificationTarget>;
    };

    assert.equal(typeof adapter.createTarget, "function");
    const target = await adapter.createTarget(context);
    const rows = await qualify(context, target);

    // Compact references only; raw diagnostics and native evidence remain private.
    t.diagnostic(JSON.stringify(rows));
    assert(rows.every(r => r.status === "QUALIFIED"), "NOT QUALIFIED target cases; inspect matrix and retained state before any fresh authorized repair");
  });
}
