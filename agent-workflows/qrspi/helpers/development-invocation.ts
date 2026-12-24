import type { DevelopmentBinding } from "./development-context.ts";
import { digest } from "../../../packages/workflow-runtime/src/storage.ts";
import { assert } from "../../../packages/workflow-runtime/src/validation.ts";
import type { DevelopmentProgress } from "./development.ts";
import type { DevelopmentDelivery } from "./development-delivery.ts";

/** Candidate verdict and known source effects outlive report/diagnostic failures.
 * This is a receipt, not authority to replay or a checkpoint to resume execution. */
export async function retainDevelopmentOutcome(state: DevelopmentProgress, delivery: DevelopmentDelivery,
  resultContract: unknown, read: (key: string) => Promise<any>, save: (key: string, value: unknown) => Promise<unknown>) {
  assert(state.status === "accepted" || state.status === "exhausted", "Primary outcome requires a finished workflow verdict");
  const value = { schemaVersion: 1, binding: state.binding, executionId: state.executionId, state: structuredClone(state),
    delivery: structuredClone(delivery), resultContract: structuredClone(resultContract) };

  await save("primary-outcome.json", value);
  const actual = await readDevelopmentOutcome(state.binding, state.executionId, read);

  assert(actual && digest(actual) === digest(value), "Primary outcome readback failed; reporting must not start");

  return value;
}

/** Legacy executions may have only result.json. Never adopt a foreign receipt. */
export async function readDevelopmentOutcome(binding: DevelopmentBinding, executionId: string, read: (key: string) => Promise<any>) {
  const value = await read("primary-outcome.json");

  if (value === undefined) return;

  assert(value?.schemaVersion === 1 && value.binding && digest(value.binding) === digest(binding) && value.executionId === executionId &&
    value.state?.binding && digest(value.state.binding) === digest(binding) && value.state.executionId === executionId &&
    ["accepted", "exhausted"].includes(value.state.status) && value.delivery && value.resultContract?.executionId === executionId &&
    value.resultContract.delivery && value.resultContract.status === value.state.status && value.resultContract.candidate === value.state.candidate &&
    digest(value.resultContract.delivery) === digest(value.delivery),
    "Primary outcome identity or content mismatch");

  return value as { schemaVersion: 1; binding: DevelopmentBinding; executionId: string; state: DevelopmentProgress; delivery: DevelopmentDelivery; resultContract: any };
}

/** Include final evidence closure in the invocation's failure boundary. Never
 * replay the operation or mask its primary failure with a cleanup error. */
export async function finalizeDevelopmentInvocation<T>(operation: () => Promise<T>, close: () => Promise<unknown>, failed: (error: unknown, stage: "operation" | "evidence-close") => Promise<unknown>) {
  let result: T | undefined, failure: unknown, hasFailure = false;
  let stage: "operation" | "evidence-close" = "operation";

  try { result = await operation(); } catch (error) { failure = error; hasFailure = true; }

  try { await close(); } catch (error) { if (!hasFailure) { failure = error; stage = "evidence-close"; }

    hasFailure = true; }

  if (hasFailure) {
    try { await failed(failure, stage); } catch { /* A diagnostic outage does not replace the original error. */ }

    throw failure;
  }

  return result as T;
}

/** A finalization failure never replaces a verified primary outcome. Legacy
 * executions without that receipt retain their conservative uncertain status. */
export async function retainDevelopmentInvocationFailure(binding: DevelopmentBinding, executionId: string,
  read: (key: string) => Promise<any>, save: (key: string, value: unknown) => Promise<unknown>, stage: "operation" | "evidence-close" = "operation") {
  const observed = await Promise.allSettled([read("progress.json"), read("delivery.json"), readDevelopmentOutcome(binding, executionId, read), read("result.json")]);
  const progress = observed[0].status === "fulfilled" ? observed[0].value : undefined;
  const delivery = observed[1].status === "fulfilled" ? observed[1].value : undefined;
  const own = progress?.executionId === executionId && progress.binding && digest(progress.binding) === digest(binding);
  const primary = observed[2].status === "fulfilled" ? observed[2].value : undefined;
  const result = observed[3].status === "fulfilled" ? observed[3].value : undefined;
  const published = result?.executionId === executionId && result.binding && digest(result.binding) === digest(binding) && result.review?.pin && result.report;
  const retainedProgress = primary?.state ?? (own ? progress : undefined);
  const failure = { binding, executionId, status: primary ? "failed" : "uncertain", stage,
    candidate: retainedProgress?.candidate, retainedDelivery: primary?.delivery ?? delivery ?? null, effectsReference: "delivery/",
    reporting: published ? "published" : "incomplete", evidence: stage === "evidence-close" ? "failed" : "inspect-retained-evidence",
    publicationMayHaveOccurred: true, admissionNotCompletionProof: true,
    ...(primary ? { primaryOutcome: { reference: "primary-outcome.json", status: primary.state.status }, supersedesPrimaryOutcome: false }
      : { supersedesProvisionalResult: "result.json" }) };
  // Each production save also projects the same run-index document. Await one
  // before the next so read/modify/write projections cannot erase each other.
  const records: [string, unknown][] = [
    ["invocation-finalization-failure.json", failure],
    ...(retainedProgress ? [["progress.json", { ...retainedProgress, status: primary?.state.status ?? "uncertain",
      currentStep: primary ? stage === "evidence-close" ? "evidence-finalization-failed" : "reporting-finalization-failed" : "invocation-finalization-failed",
      nextStep: primary ? "inspect-finalization-effects-no-task-replay" : "inspect-retained-effects-no-blind-replay", updatedAt: new Date().toISOString() }] as [string, unknown]] : []),
  ];

  for (const [key, value] of records) {
    try { await save(key, value); } catch { /* Still attempt the other diagnostic receipt. */ }
  }

  return failure;
}
