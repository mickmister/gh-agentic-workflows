import { test } from "node:test";
import assert from "node:assert/strict";
import { sealPrimary, primaryEntry, assertPrimary, type InvocationIdentity } from "./results-primary.ts";
import { jsonOutput } from "./pi.ts";
import { formattingAttempt, readFormattingResult } from "./results-recovery.ts";
import { runSessionPhase, type PhaseRequest, type SessionPhaseServices } from "./session-diagnostics.ts";

export const identity: InvocationIdentity = { session: { id: "original", parentId: null, executionId: "execution", role: "custom-report-27", sourceSha: "a".repeat(40) },
  invocationId: "fanout/27/repair/2", attempt: 2, nativeSessionId: "native", nativeSessionFile: "/private/session.jsonl",
  inputVectorDigest: "b".repeat(64), outputCandidate: "c".repeat(40), contextDigest: "d".repeat(64) };
const validate = (value: any) => { assert.equal(value.candidate, identity.outputCandidate); assert.equal(value.approval, "reject"); return value; };
const text = `<final-response>${JSON.stringify({ candidate: identity.outputCandidate, approval: "reject" })}`;

test("explicit terminal contract accepts structural B report and C REJECT missing-close fixtures, never infers approval", () => {
  // Shapes only: private historical B/C payloads were not available to this worker.
  assert.deepEqual(jsonOutput('<final-response>{"title":"B report","body":"Already delivered"}', true, true), { title: "B report", body: "Already delivered" });
  assert.equal(validate(jsonOutput(text, true, true)).approval, "reject");
  assert.throws(() => jsonOutput(text, true));
  for (const malformed of [text + " prose", text + "{}", text + "<final-response>{}", '<final-response>{"approval":',
    '<final-response>[]', '<final-response>null', '<final-response>{"x":"<final-response>"}',
    '<final-response>{}</final-response></final-response>', '{}']) assert.throws(() => jsonOutput(malformed, true, true));
});

test("sealed boundary survives later assistant/interview and rejects duplicate, stale and mutated identity", () => {
  const row = JSON.stringify({ id: "entry", type: "message", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text }] } });
  const lines = [row, JSON.stringify({ id: "interview", type: "message", message: { role: "assistant", content: [{ type: "text", text: "diagnostic failure" }] } })];
  const primary = sealPrimary(identity, "entry", primaryEntry(lines, "entry"), validate);
  assert.equal(primary.result.approval, "reject");
  assert.throws(() => { primary.result.approval = "approve"; });
  assert.throws(() => primaryEntry([row, row], "entry"));
  assert.throws(() => primaryEntry(lines, "missing"));
  assert.throws(() => assertPrimary(primary, { ...identity, attempt: 3 }));
  assert.throws(() => assertPrimary({ ...primary, digest: "bad" }, identity));
});

test("formatting recovery retains original and allows only a supplied exact-session complete result", () => {
  const original = formattingAttempt(identity, '{"approval":"reject"}');
  const saved = JSON.stringify(original);
  assert.equal(readFormattingResult(original, identity, validate).status, "needs-reformat");
  const recovery = { phase: "reformat" as const, identity, status: "complete" as const, text };
  assert.equal(readFormattingResult(original, identity, validate, recovery).status, "valid");
  assert.equal(readFormattingResult(original, identity, validate, { ...recovery, text: "{}" }).status, "exhausted");
  assert.throws(() => readFormattingResult(original, identity, validate, { ...recovery, identity: { ...identity, outputCandidate: "e".repeat(40) } }));
  assert.equal(JSON.stringify(original), saved);
  const valid = formattingAttempt(identity, text);
  assert.equal(readFormattingResult(valid, identity, validate).status, "valid"); // zero continuation
});

test("phase seam clips timeout, cancellation, lost acknowledgement without replay or result mutation", async () => {
  const primary = sealPrimary(identity, "entry", text, validate);
  const request: PhaseRequest = { identity, phase: "interview", prompt: "Explain friction only", deadline: Date.now() + 1000, ceilingMs: 15, maxOutputTokens: 1000 };
  let claims = 0, continuations = 0;
  const services: SessionPhaseServices = {
    async claimPhase() { claims++; return true; },
    async continueExact(_request, signal) { continuations++; return await new Promise(resolve => signal.addEventListener("abort", () => resolve({ identity, phase: "interview", status: "cancelled" }))); },
    async retain() {},
  };
  const options = { primary, initialPublication: "immutable-review-receipt" };
  assert.equal((await runSessionPhase(request, services, options)).status, "timeout");
  assert.equal(primary.result.approval, "reject");
  const controller = new AbortController(); controller.abort();
  assert.equal((await runSessionPhase(request, services, { ...options, signal: controller.signal })).status, "cancelled");
  assert.equal(claims, 1); assert.equal(continuations, 1);
  assert.equal((await runSessionPhase(request, { ...services, async claimPhase() { throw Error("lost ack"); } }, options)).status, "uncertain");
  assert.equal(continuations, 1);
  assert.equal((await runSessionPhase(request, { ...services, async continueExact() { return { identity, phase: "interview", status: "complete", text: "notes" }; }, async retain() { throw Error("lost PUT ack"); } }, options)).status, "uncertain");
  await assert.rejects(runSessionPhase(request, services));
  assertPrimary(primary, identity);
});
