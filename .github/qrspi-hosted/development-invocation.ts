import type { DevelopmentBinding } from "./development-context.ts";
import { digest } from "./storage.ts";

/** Include final evidence closure in the invocation's failure boundary. Never
 * replay the operation or mask its primary failure with a cleanup error. */
export async function finalizeDevelopmentInvocation<T>(operation: () => Promise<T>, close: () => Promise<unknown>, failed: (error: unknown) => Promise<unknown>) {
  let result: T | undefined, failure: unknown, hasFailure = false;
  try { result = await operation(); } catch (error) { failure = error; hasFailure = true; }
  try { await close(); } catch (error) { if (!hasFailure) failure = error; hasFailure = true; }
  if (hasFailure) {
    try { await failed(failure); } catch { /* A diagnostic outage does not replace the original error. */ }
    throw failure;
  }
  return result as T;
}

/** Distinct invocation receipt supersedes provisional result/admission output;
 * source effect journals and any known delivery remain intact for inspection. */
export async function retainDevelopmentInvocationFailure(binding: DevelopmentBinding, executionId: string,
  read: (key: string) => Promise<any>, save: (key: string, value: unknown) => Promise<unknown>) {
  const observed = await Promise.allSettled([read("progress.json"), read("delivery.json")]);
  const progress = observed[0].status === "fulfilled" ? observed[0].value : undefined;
  const delivery = observed[1].status === "fulfilled" ? observed[1].value : undefined;
  const own = progress?.executionId === executionId && progress.binding && digest(progress.binding) === digest(binding);
  await Promise.allSettled([
    save("invocation-finalization-failure.json", { binding, executionId, status: "uncertain", candidate: own ? progress.candidate : undefined,
      candidateRetention: own ? progress.candidateRetention : undefined,
      retainedDelivery: delivery ?? null, effectsReference: "delivery/", publicationMayHaveOccurred: true,
      supersedesProvisionalResult: "result.json", admissionNotCompletionProof: true }),
    ...(own ? [save("progress.json", { ...progress, status: "uncertain", currentStep: "invocation-finalization-failed",
      nextStep: "inspect-retained-effects-no-blind-replay", updatedAt: new Date().toISOString() })] : []),
  ]);
}

// Maintained host recovery boundary: prepare only; the caller separately admits
// execution under this new identity. No scheduler or native RUNNING restoration.
export { prepareRepair, consumeRepair, withRepairInvocation, type RepairInput, type RepairContext, type RepairAuthorization } from "./repair-invocation.ts";
