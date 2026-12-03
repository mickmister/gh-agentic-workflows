import { assert } from "./core.ts";
import { assertPrimary, type InvocationIdentity, type PrimaryResult } from "./results-primary.ts";

export type SessionPhase = "interview" | "reformat";
export type PhaseRequest = {
  identity: InvocationIdentity;
  phase: SessionPhase;
  prompt: string;
  deadline: number;
  ceilingMs: number;
  maxOutputTokens: number;
};
export type PhaseReceipt = {
  identity: InvocationIdentity;
  phase: SessionPhase;
  status: "complete" | "failed" | "cancelled" | "timeout" | "forbidden-tool" | "uncertain";
  text?: string;
};
/** Shared runtime owns registration, phase exclusivity and private persistence.
 * claimPhase must be backed by that authority, NOT a PrivateStore read/PUT pair.
 * A lost acknowledgement is uncertain and must never be retried here. */
export interface SessionPhaseServices {
  claimPhase(request: PhaseRequest): Promise<boolean>;
  continueExact(request: PhaseRequest, signal: AbortSignal): Promise<PhaseReceipt>;
  retain(receipt: PhaseReceipt): Promise<void>;
}
export async function runSessionPhase(request: PhaseRequest, services: SessionPhaseServices,
  options: { primary?: PrimaryResult; initialPublication?: string; signal?: AbortSignal } = {}): Promise<PhaseReceipt> {
  assert(["interview", "reformat"].includes(request.phase) && request.prompt.length > 0 && request.prompt.length <= 24000 &&
    Number.isSafeInteger(request.ceilingMs) && request.ceilingMs > 0 && Number.isSafeInteger(request.maxOutputTokens) &&
    request.maxOutputTokens > 0 && Number.isSafeInteger(request.deadline), "Invalid selected session phase bounds");
  if (request.phase === "interview") {
    assert(options.primary && options.initialPublication, "Interview requires sealed primary and initial publication receipt");
    assertPrimary(options.primary, request.identity);
  } else assert(!options.primary, "Reformat cannot replace a sealed primary");
  const receipt = (status: PhaseReceipt["status"]): PhaseReceipt => ({ identity: structuredClone(request.identity), phase: request.phase, status });
  const remaining = Math.min(request.ceilingMs, request.deadline - Date.now());
  if (options.signal?.aborted) return receipt("cancelled");
  if (remaining <= 0) return receipt("timeout");
  // No retry, even when the claim or its acknowledgement is lost.
  try { if (!await services.claimPhase(request)) return receipt("uncertain"); }
  catch { return receipt("uncertain"); }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let outcome: PhaseReceipt;
  const aborted = new Promise<PhaseReceipt>(resolve => {
    controller.signal.addEventListener("abort", () => resolve(receipt(options.signal?.aborted ? "cancelled" : "timeout")), { once: true });
  });
  const cancel = () => controller.abort();
  options.signal?.addEventListener("abort", cancel, { once: true });
  // Claim time consumes the same invocation deadline, not a fresh budget.
  timer = setTimeout(cancel, Math.max(0, Math.min(remaining, request.deadline - Date.now())));
  try {
    if (options.signal?.aborted) cancel();
    outcome = await Promise.race([aborted, services.continueExact(structuredClone(request), controller.signal)]);
    assert(outcome.phase === request.phase && JSON.stringify(outcome.identity) === JSON.stringify(request.identity), "Phase receipt identity mismatch");
    if (options.primary) assertPrimary(options.primary, request.identity);
    assert(outcome.text === undefined || typeof outcome.text === "string" && Buffer.byteLength(outcome.text) <= 64000, "Phase output exceeds bound");
  } catch { outcome = receipt("failed"); }
  finally { clearTimeout(timer); options.signal?.removeEventListener("abort", cancel); }
  try { await services.retain(outcome); } catch { return receipt("uncertain"); }
  return outcome;
}
