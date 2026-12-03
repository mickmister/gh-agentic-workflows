import { assert } from "./core.ts";
import { jsonOutput } from "./pi.ts";
import { resultDigest, type InvocationIdentity } from "./results-primary.ts";
import type { PhaseReceipt } from "./session-diagnostics.ts";

export type FormattingAttempt = { identity: InvocationIdentity; text: string; digest: string };
export function formattingAttempt(identity: InvocationIdentity, text: string): FormattingAttempt {
  return structuredClone({ identity, text, digest: resultDigest({ identity, text }) });
}
/** Spec Kit selects at most one continuation. This reader never dispatches one,
 * never mutates retained attempts and never accepts a different role/candidate. */
export function readFormattingResult<T>(original: FormattingAttempt, identity: InvocationIdentity,
  validate: (value: unknown) => T, recovery?: PhaseReceipt):
  { status: "valid"; result: T; source: "original" | "reformat" } | { status: "needs-reformat" | "exhausted" | "uncertain" } {
  assert(original.digest === resultDigest({ identity: original.identity, text: original.text }) &&
    resultDigest(original.identity) === resultDigest(identity), "Stale formatting attempt");
  try { return { status: "valid", result: validate(jsonOutput(original.text, true, true)), source: "original" }; }
  catch { /* Retain original unchanged; only explicitly supplied recovery may follow. */ }
  if (!recovery) return { status: "needs-reformat" };
  assert(recovery.phase === "reformat" && resultDigest(recovery.identity) === resultDigest(identity), "Recovery session/candidate mismatch");
  if (recovery.status !== "complete") return { status: recovery.status === "uncertain" ? "uncertain" : "exhausted" };
  try { return { status: "valid", result: validate(jsonOutput(recovery.text ?? "", true, true)), source: "reformat" }; }
  catch { return { status: "exhausted" }; }
}
