import { ListObjectsV2Command } from "@aws-sdk/client-s3";
import { assert } from "../../../packages/workflow-runtime/src/validation.ts";
import type { DevelopmentBinding as Binding } from "./development-context.ts";
import { digest, type PrivateStore } from "../../../packages/workflow-runtime/src/storage.ts";
import { nativeSummary } from "./analyze-native.ts";
import { evaluators, developmentEvaluators } from "./development.ts";
import { projectCacheSummary } from "../../../packages/workflow-runtime/src/cache/project-cache.ts";
import { readDevelopmentOutcome } from "./development-invocation.ts";

// Return selected constants, never native/provider prose or captured shell output.
export function developmentFailure(message: unknown) {
  if (typeof message !== "string") return "unknown";

  const reasons = [
    ["Native Pi assistant failed or did not finish normally", "native-not-completed"],
    ["Native Pi cancellation", "native-cancelled"],
    ["Declared role setup failed", "setup-failed"],
    ["Implementation requires explicit changed paths", "invalid-implementation-receipt"],
    ["Evaluation requires explicit current-candidate", "invalid-evaluation-receipt"],
    ["Evaluation ", "invalid-evaluation-receipt"],
    ["Worker changed its assigned commit", "worker-commit-changed"],
    ["Evaluator changed candidate source", "evaluator-source-changed"],
    ["Bound exceeded:", "evidence-bound-exceeded"],
    ["Role capability does not permit", "role-capability-denied"],
    ["Invalid execution arguments", "invalid-command-arguments"],
    ["Unexpected token", "invalid-agent-json"],
    ["not valid JSON", "invalid-agent-json"],
    ["Unexpected end of JSON", "invalid-agent-json"],
    ["Role did not complete", "role-incomplete"],
    ["Native development role failed", "native-launcher-failed"],
    ["Development execution interrupted", "execution-interrupted"],
  ] as const;

  return reasons.find(([text]) => message.includes(text))?.[1] ?? "unknown";
}

/** Bound GET/list-only inspection, also used for automatic post-work assessment. */
export async function inspectDevelopment(store: PrivateStore, key: string, binding: Binding,
  observeEvents?: (events: readonly any[]) => void) {
  assert(key === `development/${digest(binding)}`, "Inspection binding mismatch");
  const identity = (await store.read(`${key}/identity.json`))?.value;

  assert(identity && digest(identity.binding) === digest(binding) && /^\d+-\d+$/.test(identity.executionId), "Development execution identity missing");
  const state = (await store.read(`${key}/progress.json`))?.value;

  assert(state && digest(state.binding) === digest(binding) && state.executionId === identity.executionId && Number.isSafeInteger(state.cycle) && state.cycle >= 0 && state.cycle <= (state.maxCycles === 1 ? 1 : state.maxCycles === 6 ? 18 : 12), "Development progress binding mismatch");
  const primary = await readDevelopmentOutcome(binding, identity.executionId, async name => (await store.read(`${key}/${name}`))?.value);
  const finalization = (await store.read(`${key}/invocation-finalization-failure.json`))?.value;

  assert(!finalization || finalization.executionId === identity.executionId && digest(finalization.binding) === digest(binding), "Finalization binding mismatch");
  const agents: unknown[] = [];
  const roles = identity.request ? developmentEvaluators(identity.request) : evaluators;

  for (let cycle = 1; cycle <= state.cycle; cycle++) for (const role of ["implementer", ...roles]) {
    const archive = (await store.read(`${key}/cycles/${cycle}/native/${role}.json`))?.value;
    const interrupted = archive ? undefined : (await store.read(`${key}/cycles/${cycle}/interrupted/${role}.json`))?.value;
    const retained = archive ?? interrupted;

    agents.push(retained ? { ...nativeSummary(retained), environmentCaches: projectCacheSummary(retained.environmentCaches), cycle, role, evidence: archive ? "completed-archive" : "interrupted-archive" } : { cycle, role, evidence: "missing-or-incomplete" });
  }

  const prefix = `${store.prefix}${key}/evidence/`, events: any[] = [], spans: any[] = [];
  let token: string | undefined, objects = 0;

  do {
    const page = await store.client.send(new ListObjectsV2Command({ Bucket: store.bucket, Prefix: prefix, MaxKeys: 1000, ContinuationToken: token }));

    for (const object of page.Contents ?? []) {
      const objectKey = object.Key;

      assert(++objects <= 10000 && objectKey && objectKey.startsWith(prefix), "Evidence listing exceeds binding/bound");
      const suffix = objectKey.slice(prefix.length);

      assert(/^(?:chunks\/\d{6}|spans\/[a-f0-9]{16})\.json$/.test(suffix), "Unexpected development evidence object");
      const value = (await store.read(objectKey.slice(store.prefix.length)))?.value;

      assert(value, "Listed evidence disappeared");

      if (suffix.startsWith("chunks/")) {
        assert(digest(value.binding) === digest(binding) && value.executionId === identity.executionId && Array.isArray(value.events), "Evidence payload binding mismatch");
        events.push(...value.events);
      } else for (const resource of value.resourceSpans ?? []) {
        const attrs = Object.fromEntries((resource.resource?.attributes ?? []).map((a: any) => [a.key, a.value?.stringValue]));

        assert(attrs["qrspi.execution_id"] === identity.executionId && attrs["qrspi.workspace_ref"] === binding.workspace_ref, "OTLP binding mismatch");
        for (const scope of resource.scopeSpans ?? []) spans.push(...scope.spans);
      }
    }

    token = page.IsTruncated ? page.NextContinuationToken : undefined;
    assert(!page.IsTruncated || token, "Evidence pagination is incomplete");
  } while (token);

  events.sort((a, b) => a.sequence - b.sequence);
  const active = new Set<string>(); let sequence = 0, failed = 0;
  const failures: { operation: string; reason: string }[] = [];

  for (const event of events) {
    assert(event.sequence === ++sequence, "Evidence sequence missing/duplicated");

    if (event.kind === "started") active.add(event.data.spanId);
    else if (event.kind === "completed" || event.kind === "failed") {
      assert(active.delete(event.data.spanId), "Evidence settlement has no intent");

      if (event.kind === "failed") {
        failed++;
        failures.push({ operation: ["session", "workspace_operation", "command", "development_control"].includes(event.operation) ? event.operation : "other",
          reason: developmentFailure(event.data.privateError?.message) });
      }
    }
  }

  // In-memory consumers can verify a bounded proof from the already downloaded,
  // binding/sequence-validated events without printing native payloads or relisting S3.
  observeEvents?.(events);
  const engine = (await store.read(`${key}/engine.json`))?.value;
  let engineStatus = "missing";

  try { engineStatus = JSON.parse(engine.output).status; } catch {}

  return { binding, status: primary?.state.status ?? state.status, cycle: state.cycle, currentStep: state.currentStep, nextStep: state.nextStep, candidate: primary?.state.candidate ?? state.candidate ?? null,
    primaryOutcome: primary ? { reference: "primary-outcome.json", status: primary.state.status, delivery: primary.delivery.status } : null,
    finalization: finalization ? { status: finalization.status, reporting: finalization.reporting, evidence: finalization.evidence } : null,
    engine: { status: ["completed", "failed", "aborted", "missing"].includes(engineStatus) ? engineStatus : "unknown", commit: engine?.specKitCommit ?? null },
    agents, evidence: { objects, events: events.length, spans: spans.length, failedSpans: spans.filter(s => s.status?.code === 2).length, failedOperations: failed, failures: failures.slice(0, 50), unresolvedOperations: active.size },
    providerRequestSpansAvailable: false, billingVerified: false, phaseApproval: false, replayAuthorized: false };
}
