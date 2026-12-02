import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyNative, jsonOutput } from "./pi.ts";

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
  assert.throws(() => jsonOutput(`The CLI now uses incremental decoding.\n${json}`, true), /tag pair/);
  assert.deepEqual(jsonOutput(`The CLI now uses incremental decoding.\n<final-response>${json}</final-response>\nTests passed.`, true), result);
  assert.deepEqual(jsonOutput('<final-response>{"summary":"\\u003c/final-response> & bytes"}</final-response>', true), { summary: "</final-response> & bytes" });
  for (const text of [json, `<final-response>${json}`, `</final-response>${json}<final-response>`,
    `<final-response>${json}</final-response><final-response>${json}</final-response>`,
    '<final-response>{"summary":"<literal>"}</final-response>',
    '<final-response>```json\n{}\n```</final-response>', '<final-response>not JSON</final-response>'])
    assert.throws(() => jsonOutput(text, true));
  assert.throws(() => jsonOutput(`<final-response>{}</final-response>${"x".repeat(256000)}`, true), /Bound exceeded/);
  // Historical whole-response JSON/fenced JSON remains readable by unchanged consumers.
  assert.deepEqual(jsonOutput(json), result);
  assert.deepEqual(jsonOutput(`\`\`\`json\n${json}\n\`\`\``), result);
});
