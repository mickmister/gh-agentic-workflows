import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AdmissionAuthority, digest, type Versioned, type ConditionalRecords } from "../../packages/workflow-tools/src/admission.ts";
import { RecoveryAuthority } from "../../packages/workflow-tools/src/recovery.ts";
import { prepareRepair, consumeRepair, withRepairInvocation, guardRepairTool, type RepairContext, type RepairInput } from "./repair-invocation.ts";

export async function repairFixture() {
  const rows = new Map<string, Versioned>(); let version = 0;
  const records: ConditionalRecords = {
    async read(key) { return structuredClone(rows.get(key) ?? null); },
    async replace(key, expected, value) {
      if ((rows.get(key)?.version ?? null) !== expected) return null;
      const row = { value: structuredClone(value), version: String(++version) }; rows.set(key, row); return structuredClone(row);
    },
  };
  const authority = new AdmissionAuthority(records), recovery = new RecoveryAuthority(authority, {
    async readCheckpoint() { return null; }, async writeCheckpoint() { throw Error("not used by fresh invocation"); },
  }, () => 1000);
  const pin = { repository: "owner/repo", commit: "a".repeat(40), path: "workflow.yml" };
  const original = (await authority.admit("github:1", { id: "pending", workspace: "fixture", state: "running", resolved: {
    intent: { workspace: "fixture", key: "original", workflow: "development", input: {} }, runtime: pin, definition: pin, sources: [],
    policies: { standaloneResult: "receipt", onboardingStorage: "configured-store", workflowPublication: "explicit" },
  } })).current;
  const acknowledged = await authority.update(original, { phase: "acknowledged" }); const owner = randomUUID();
  const active = await recovery.begin(acknowledged, { owner, occurrence: "freeze/publish", contextDigest: "b".repeat(64), environmentDigest: "c".repeat(64), deadline: 10000 });
  const input: RepairInput = { originalExecution: active.value.receipt.id, failedOccurrence: "freeze/publish", repairKey: "repair-1", actor: "github:1", workspace: "fixture",
    retained: { candidate: "candidate-bundle.json", source: "source-vector.json", context: "identity.json", environment: "environment.json", result: "submissions/implementer.json", failure: "git-diagnostics/rejected.json" } };
  const evidence = { retained: input.retained, contextDigest: "b".repeat(64), environmentDigest: "c".repeat(64), sourceVectorDigest: "d".repeat(64), candidateDigest: "e".repeat(64),
    effectState: "known-unsent" as "known-unsent" | "unknown", stopped: true, repairAllowed: true, capabilities: ["files.write", "execute.run", "result.submit"] };
  const controller = new AbortController();
  const context: RepairContext = { authority, recovery, actor: "github:1", workspace: "fixture", owner, fence: 1, signal: controller.signal, inspect: async () => structuredClone(evidence) };
  return { input, context, evidence, rows, controller, original: active, digest };
}

test("fresh repair authorization retains exact provenance, duplicates converge and changed intent conflicts", async () => {
  const f = await repairFixture(), before = structuredClone(f.rows.get(f.input.originalExecution)!.value.receipt);
  const first = await prepareRepair(f.input, f.context), second = await prepareRepair(f.input, f.context);
  assert.deepEqual(first, second); assert.notEqual(first.invocationId, f.input.originalExecution);
  assert.equal(f.rows.size, 2); assert.deepEqual(f.rows.get(f.input.originalExecution)!.value.receipt, before);
  const provenance = (f.rows.get(first.invocationId)!.value.receipt.resolved.intent.input.repair as any);
  assert.deepEqual(provenance.retained, f.input.retained); assert(provenance.changedCandidateNeedsFreshReviewAndTest);
  await assert.rejects(prepareRepair({ ...f.input, retained: { ...f.input.retained, failure: "other.json" } }, { ...f.context,
    inspect: async input => ({ ...f.evidence, retained: input.retained }) }), /Intent key conflict/);
});

for (const fault of ["cancel", "stale", "unknown", "actor", "generation", "not-stopped", "denied"]) test(`repair denies ${fault}`, async () => {
  const f = await repairFixture();
  if (fault === "cancel") {
    const row = f.rows.get(f.input.originalExecution)!;
    await f.context.authority.update(row, { cancellationRequested: true });
  }
  if (fault === "stale") f.context.owner = randomUUID();
  if (fault === "unknown") f.evidence.effectState = "unknown";
  if (fault === "actor") f.context.actor = "github:2";
  if (fault === "generation") f.evidence.environmentDigest = "f".repeat(64);
  if (fault === "not-stopped") f.evidence.stopped = false;
  if (fault === "denied") f.evidence.repairAllowed = false;
  await assert.rejects(prepareRepair(f.input, f.context)); assert.equal(f.rows.size, 1);
});

test("inspection-time cancellation and stale updates cannot admit repair", async () => {
  const f = await repairFixture();
  f.context.inspect = async () => {
    await f.context.authority.update(f.rows.get(f.input.originalExecution)!, { cancellationRequested: true });
    return structuredClone(f.evidence);
  };
  await assert.rejects(prepareRepair(f.input, f.context)); assert.equal(f.rows.size, 1);
});

for (const change of ["cancel", "owner"]) test(`admission-time ${change} cannot produce usable repair`, async () => {
  const f = await repairFixture();
  const admit = f.context.authority.admit.bind(f.context.authority);
  f.context.authority.admit = async (...args) => {
    const result = await admit(...args);
    const current = f.rows.get(f.input.originalExecution)!;
    // Trusted store fixture injects an ownership transition between operations.
    if (change === "cancel") await f.context.authority.update(current, { cancellationRequested: true });
    else f.rows.set(f.input.originalExecution, { ...current, version: "changed", value: { ...current.value,
      recovery: { ...current.value.recovery!, owner: randomUUID() } } });
    return result;
  };
  await assert.rejects(prepareRepair(f.input, f.context));
});

test("consumption claims original generation once and enforces capability/cancellation on tools", async () => {
  const f = await repairFixture(), authorization = await prepareRepair(f.input, f.context);
  const consumed = await consumeRepair(authorization, f.context);
  await assert.rejects(consumed.guard("files.read"), /capability denied/);
  await consumed.guard("files.write");
  await assert.rejects(consumeRepair(authorization, f.context));
  await f.context.authority.update(f.rows.get(f.input.originalExecution)!, { cancellationRequested: true });
  await assert.rejects(consumed.guard("result.submit"));
});

test("cancellation after preparation denies consumption", async () => {
  const f = await repairFixture(), authorization = await prepareRepair(f.input, f.context);
  await f.context.authority.update(f.rows.get(f.input.originalExecution)!, { cancellationRequested: true });
  await assert.rejects(consumeRepair(authorization, f.context));
});

for (const change of ["cancel", "owner"]) test(`claim-time ${change} denies usable repair`, async () => {
  const f = await repairFixture(), authorization = await prepareRepair(f.input, f.context);
  const update = f.context.authority.update.bind(f.context.authority);
  f.context.authority.update = async (...args) => {
    const next = await update(...args);
    if (next.value.receipt.id === authorization.invocationId) {
      const original = f.rows.get(f.input.originalExecution)!;
      if (change === "cancel") await update(original, { cancellationRequested: true });
      else f.rows.set(f.input.originalExecution, { ...original, version: "changed", value: { ...original.value,
        recovery: { ...original.value.recovery!, owner: randomUUID() } } });
    }
    return next;
  };
  await assert.rejects(consumeRepair(authorization, f.context));
});

test("changed evidence and expanded capabilities cannot consume retained authorization", async () => {
  const f = await repairFixture(), authorization = await prepareRepair(f.input, f.context);
  await assert.rejects(consumeRepair({ ...authorization, capabilities: [...authorization.capabilities, "files.read"] }, f.context), /binding mismatch/);
  f.evidence.effectState = "unknown";
  await assert.rejects(consumeRepair(authorization, f.context), /evidence changed/);
});

test("scoped runtime tool boundary denies undeclared repair effects", async () => {
  const f = await repairFixture(), authorization = await prepareRepair(f.input, f.context);
  await withRepairInvocation(authorization, f.context, async () => {
    await guardRepairTool(authorization.invocationId, "files.write");
    await assert.rejects(guardRepairTool(authorization.invocationId, "files.read"), /capability denied/);
    await assert.rejects(guardRepairTool(f.input.originalExecution, "files.write"), /identity mismatch/);
  });
});
