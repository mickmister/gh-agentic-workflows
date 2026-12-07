import { AsyncLocalStorage } from "node:async_hooks";
import { assert } from "./core.ts";
import { AdmissionAuthority, digest } from "../../packages/workflow-tools/src/admission.ts";
import { RecoveryAuthority } from "../../packages/workflow-tools/src/recovery.ts";

export type RepairInput = {
  originalExecution: string; failedOccurrence: string; repairKey: string;
  actor: string; workspace: string;
  retained: { candidate: string; source: string; context: string; environment: string; result: string; failure: string };
};
export type RepairContext = {
  authority: AdmissionAuthority; recovery: RecoveryAuthority;
  /** Authenticated host identity, never derived from model arguments. */
  actor: string; workspace: string; owner: string; fence: number; signal: AbortSignal;
  /** Trusted inspection pins exact objects and effect state. No prose classifier.
   * References include private diagnostics, sealed results and candidate closure. */
  inspect: (input: RepairInput) => Promise<{
    retained: RepairInput["retained"]; contextDigest: string; environmentDigest: string;
    sourceVectorDigest: string; candidateDigest: string;
    effectState: "known-unsent" | "reconciled" | "unknown" | "conflict";
    stopped: boolean; repairAllowed: boolean;
    capabilities: string[];
  }>;
};
export type RepairAuthorization = {
  invocationId: string; resultIdentity: string; originalExecution: string;
  failedOccurrence: string; retained: RepairInput["retained"]; capabilities: string[];
};
/** Mechanical preparation only. No dispatch, unsealing, resume or source effect.
 * The host must present a live recovery owner for the original occurrence.
 * AdmissionAuthority's conditional store, not private S3 check-before-PUT, owns
 * stable-key idempotence. Unknown effects deny even if inference is unavailable. */
export async function prepareRepair(input: RepairInput, context: RepairContext): Promise<RepairAuthorization> {
  context.signal.throwIfAborted();
  assert(context.recovery.authority === context.authority, "Repair authorities must share the same conditional store");
  assert(input.actor === context.actor && input.workspace === context.workspace, "Repair authenticated actor/workspace mismatch");
  assert(/^[a-zA-Z0-9][\w.-]{0,159}$/.test(input.repairKey) && /^[a-f0-9]{64}$/.test(input.originalExecution) &&
    input.failedOccurrence.length > 0 && input.failedOccurrence.length <= 1000, "Invalid repair identity");
  assert(Object.values(input.retained).every(ref => typeof ref === "string" && ref.length > 0 && ref.length <= 2000), "Exact retained repair references required");
  const current = await context.recovery.assertActive(input.originalExecution, context.owner, context.fence);
  const state = current.value.recovery!;
  assert(current.value.actor === context.actor && current.value.receipt.workspace === context.workspace &&
    state.occurrence === input.failedOccurrence, "Repair original execution/occurrence mismatch");
  const evidence = await context.inspect(input);
  assert(digest(evidence.retained) === digest(input.retained) && evidence.contextDigest === state.contextDigest &&
    evidence.environmentDigest === state.environmentDigest && /^[a-f0-9]{64}$/.test(evidence.sourceVectorDigest) &&
    /^[a-f0-9]{64}$/.test(evidence.candidateDigest), "Repair retained generation mismatch");
  assert(evidence.stopped && evidence.repairAllowed, "Repair needs a stopped writer and explicit host authorization");
  assert(evidence.effectState === "known-unsent" || evidence.effectState === "reconciled", "Unresolved publication effects block source repair");
  assert(evidence.capabilities.length > 0 && evidence.capabilities.length <= 32 &&
    evidence.capabilities.every(value => /^[a-zA-Z0-9][\w.-]{0,159}$/.test(value)), "Explicit repair task capabilities required");
  context.signal.throwIfAborted();
  // Pin the original generation across private inspection and admission.
  // Consumption must conditionally claim this generation before any execution.
  const refreshed = await context.recovery.assertActive(input.originalExecution, context.owner, context.fence);
  assert(refreshed.version === current.version, "Stale repair authority; reload without replay");

  const provenance = { ...input, originalGeneration: refreshed.value.generation, owner: context.owner, fence: context.fence, evidence, priorResultsImmutable: true, changedCandidateNeedsFreshReviewAndTest: true };
  const original = current.value.receipt;
  const admitted = await context.authority.admit(context.actor, { ...original, id: "pending", state: "queued",
    provider: undefined, checkpoint: undefined, result: undefined,
    resolved: { ...original.resolved, intent: { ...original.resolved.intent, key: input.repairKey,
      input: { repair: provenance } } } });
  context.signal.throwIfAborted();
  const after = await context.recovery.assertActive(input.originalExecution, context.owner, context.fence);
  assert(after.version === refreshed.version, "Stale repair authority during admission; no dispatch permitted");
  const invocationId = admitted.current.value.receipt.id;
  assert(invocationId !== input.originalExecution && !admitted.current.value.cancellationRequested, "Repair identity canceled or not fresh");
  return { invocationId, resultIdentity: `${invocationId}/primary`, originalExecution: input.originalExecution,
    failedOccurrence: input.failedOccurrence, retained: input.retained, capabilities: evidence.capabilities };
}

/** Consume once at the maintained host boundary. The original-generation CAS is
 * the repair claim. Authorization alone is never permission to execute. The
 * returned guard must run before EVERY task tool (including result sealing).
 * The host still owns stopping/joining in-flight work on cancellation. */
export async function consumeRepair(authorization: RepairAuthorization, context: RepairContext) {
  authorization = structuredClone(authorization);
  assert(context.recovery.authority === context.authority, "Repair authorities must share the same conditional store");
  context.signal.throwIfAborted();
  const admitted = await context.authority.records.read(authorization.invocationId);
  assert(admitted && admitted.value.phase === "known-unsent" && !admitted.value.cancellationRequested,
    "Repair already consumed or canceled");
  const provenance = admitted.value.receipt.resolved.intent.input.repair as any;
  assert(provenance && admitted.value.actor === context.actor && admitted.value.receipt.workspace === context.workspace &&
    digest(authorization) === digest({ invocationId: admitted.value.receipt.id,
      resultIdentity: `${admitted.value.receipt.id}/primary`, originalExecution: provenance.originalExecution,
      failedOccurrence: provenance.failedOccurrence, retained: provenance.retained, capabilities: provenance.evidence.capabilities }) &&
    provenance.owner === context.owner && provenance.fence === context.fence, "Repair authorization binding mismatch");
  const evidence = await context.inspect(provenance as RepairInput);
  assert(digest(evidence) === digest(provenance.evidence), "Repair evidence changed before consumption");
  const current = await context.recovery.assertActive(authorization.originalExecution, context.owner, context.fence);
  assert(current.value.generation === provenance.originalGeneration, "Stale repair original generation");
  // Single-original CAS: concurrent preparations cannot both consume authority.
  const claimed = await context.authority.update(current, {});
  const started = await context.authority.update(admitted, { phase: "attempted" });
  const guard = async (capability: string) => {
    context.signal.throwIfAborted();
    assert(authorization.capabilities.includes(capability), `Repair capability denied: ${capability}`);
    const original = await context.recovery.assertActive(authorization.originalExecution, context.owner, context.fence);
    const repair = await context.authority.records.read(authorization.invocationId);
    assert(original.version === claimed.version && repair?.version === started.version && !repair.value.cancellationRequested,
      "Stale or canceled repair claim");
  };
  // Recheck after both writes: cancellation/ownership changes never return usable authority.
  await guard(authorization.capabilities[0]);
  return { authorization, guard };
}

const repairScope = new AsyncLocalStorage<{ invocationId: string; guard: (capability: string) => Promise<void> }>();
/** Existing runtime only; not a scheduler. Scope propagates to native tool bridge. */
export async function withRepairInvocation<T>(authorization: RepairAuthorization, context: RepairContext, run: () => Promise<T>) {
  const consumed = await consumeRepair(authorization, context);
  return repairScope.run({ invocationId: authorization.invocationId, guard: consumed.guard }, run);
}
export async function guardRepairTool(executionId: string, capability: string) {
  const scope = repairScope.getStore();
  if (!scope) return;
  assert(scope.invocationId === executionId, "Repair invocation identity mismatch");
  await scope.guard(capability);
}
