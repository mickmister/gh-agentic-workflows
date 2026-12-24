import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyNative, jsonOutput } from "../src/pi.ts";
import { evaluation } from "../../../agent-workflows/qrspi/helpers/development.ts";
import { reviewDraft } from "../../../agent-workflows/qrspi/helpers/review-draft.ts";

test("native errors and cancellation cannot be hidden by engine settlement", () => {
  const row = (stopReason: string) => JSON.stringify({ type: "message", message: { role: "assistant", stopReason } });

  assert.throws(() => verifyNative([row("error")]));
  assert.equal(verifyNative([row("error"), row("stop")]).recoveredAssistantErrors, 1);
  assert.throws(() => verifyNative([row("stop"), row("error")]));
  assert.throws(() => verifyNative([row("aborted"), row("stop")]), /cancellation/);
  assert.throws(() => verifyNative([]));
});

test("tagged role results tolerate explanatory prose without scraping arbitrary JSON", () => {
  const result = { summary: "CLI repaired", paths: ["cli.ts"] };
  const json = JSON.stringify(result);

  assert.throws(() => jsonOutput(`The CLI now uses incremental decoding.\n${json}`, true), /opening marker/);
  assert.deepEqual(jsonOutput(`The CLI now uses incremental decoding.\n<final-response>${json}</final-response>\nTests passed.`, true), result);
  assert.deepEqual(jsonOutput('<final-response>{"summary":"\\u003c/final-response> & bytes"}</final-response>', true), { summary: "</final-response> & bytes" });
  for (const text of [json, `</final-response>${json}<final-response>`,
    `<final-response>${json}</final-response><final-response>${json}</final-response>`,
    '<final-response>{"summary":"<literal>"}</final-response>',
    '<final-response>```json\n{}\n```</final-response>', '<final-response>not JSON</final-response>'])
    assert.throws(() => jsonOutput(text, true));
  assert.throws(() => jsonOutput(`<final-response>{}</final-response>${"x".repeat(256000)}`, true), /Bound exceeded/);
  // Historical whole-response JSON/fenced JSON remains readable by unchanged consumers.
  assert.deepEqual(jsonOutput(json), result);
  assert.deepEqual(jsonOutput(`\`\`\`json\n${json}\n\`\`\``), result);
});

test("missing closing markers preserve complete report and exact-candidate rejection results", () => {
  // Structural regressions for the retained report-author and evaluator failures;
  // these are not copies of historical private payloads or approvals.
  const report = { title: "Delivered changes", purpose: "Inspect retained evidence", question: "Any findings?", body: "Source delivered; reporting is separate." };
  const candidate = "a".repeat(40), rejection = { candidate, approval: "reject", summary: "Independent review", findings: ["Repair required"] };

  assert.deepEqual(reviewDraft(jsonOutput(`Report follows.\n<final-response>\n${JSON.stringify(report)}\n`)), report);
  const text = `<final-response>${JSON.stringify(rejection)}`;

  assert.equal(evaluation(jsonOutput(text, true), "reviewer-3", "original-session", candidate).approval, "reject");
  assert.throws(() => evaluation(jsonOutput(text, true), "reviewer-3", "original-session", "b".repeat(40)));
  assert.throws(() => reviewDraft(jsonOutput('<final-response>{"title":"Incomplete role schema"}')));
});

test("last-brace framing ignores missing, malformed or repeated closing-tag suffixes", () => {
  const result = { summary: "A string can contain } and nested data", nested: { ok: true } };

  for (const requireTag of [false, true]) {
    for (const suffix of ["", "\nDone.", "</final-response>", "</final-response", "</final-response extra>",
      "</wrong-tag>", "</final-response></final-response>", "\n```\nDone."])
      assert.deepEqual(jsonOutput(`<final-response>${JSON.stringify(result)}${suffix}`, requireTag), result);
  }
});

test("last-brace framing never repairs malformed JSON or selects an arbitrary later object", () => {
  for (const requireTag of [false, true]) {
    for (const text of ['<final-response>{"summary":"truncated"', '<final-response>{"nested":{}',
      '<final-response>{} {}', '<final-response>prose {}', '<final-response>{}<final-response>{}',
      '<final-response>{}</final-response>{"later":"object"}',
      '<final-response>```json\n{}\n```', '<final-response>{"summary":"<literal>"}',
      '<final-response>[]', '<final-response>null', '<final-response>true', '<final-response>42',
      '<final-response>[]</final-response>']) assert.throws(() => jsonOutput(text, requireTag), text);
    assert.deepEqual(jsonOutput('<final-response>{"summary":"\\u003c/final-response>"}', requireTag), { summary: "</final-response>" });
  }
});
