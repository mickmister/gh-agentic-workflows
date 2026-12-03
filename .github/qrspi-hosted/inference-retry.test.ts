import { test } from "node:test";
import assert from "node:assert/strict";
import { InferenceRetryGate, retryAfterMs, retryPolicy, transientFailure, type RetryObservation } from "./inference-retry.ts";

test("only transient failures qualify and server retry hints retain their minimum", () => {
  for (const error of ["429: rate limit", "502: retry_after", "503: auth_unavailable: server_is_overloaded", "504: timeout", "ECONNRESET"])
    assert(transientFailure(error), error);
  for (const error of ["401: auth_unavailable", "403: overloaded account forbidden", "400: invalid model", "invalid JSON result"])
    assert.equal(transientFailure(error), false, error);
  assert.equal(retryAfterMs("60"), 60000);
  assert.equal(retryAfterMs("Thu, 03 Dec 2026 12:01:00 GMT", Date.parse("2026-12-03T12:00:00Z")), 60000);
  assert.equal(retryAfterMs("invalid"), 0);
  assert.throws(() => retryPolicy('{"maxRetries":99}'));
  assert.throws(() => retryPolicy('{"baseDelayMs":0}'));
  assert.throws(() => retryPolicy('{"provider":"fallback"}'));
});

test("native backoff time is credited, jitter desynchronizes and success resets an outage", async () => {
  let now = 0; const waits: number[] = [], events: RetryObservation[] = [];
  const gate = new InferenceRetryGate(retryPolicy(), async value => { events.push(value); }, () => now, () => .5,
    async ms => { waits.push(ms); now += ms; });
  await gate.failed('503: {"retry_after":60}');
  now += 15000; // Pi already performed its first native backoff.
  await gate.beforeRequest(); assert.deepEqual(waits, [52500]);
  assert.equal(events.at(-1)?.state, "retrying");
  await gate.succeeded(); assert.equal(gate.failures, 0);
  await gate.failed("503: busy"); assert.equal(gate.started, now);
  now += 15000; await gate.beforeRequest(); assert.equal(waits.at(-1), 7500);
});

test("server hints beyond the budget fail without a premature request; waits abort", async () => {
  const events: RetryObservation[] = [];
  const gate = new InferenceRetryGate(retryPolicy(), async value => { events.push(value); }, () => 0, () => 0,
    async () => assert.fail("Oversized hint must not be shortened and retried"));
  await gate.failed("503: busy", 900000);
  await assert.rejects(gate.beforeRequest(), /budget exhausted/);
  assert.equal(events.at(-1)?.state, "exhausted");
  const cancelled = new InferenceRetryGate(retryPolicy(), async value => { events.push(value); });
  await cancelled.failed("503: busy");
  await assert.rejects(cancelled.beforeRequest(AbortSignal.abort()));
  assert.equal(events.at(-1)?.state, "cancelled");
  const permanent = new InferenceRetryGate(retryPolicy(), async value => { events.push(value); });
  assert.equal(await permanent.failed("403: overloaded account forbidden"), false);
  await assert.rejects(permanent.beforeRequest(), /not retryable/);
  assert.equal(events.at(-1)?.state, "not-retryable");
});
