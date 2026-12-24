import { test } from "node:test";
import assert from "node:assert/strict";
import { InferenceRetryGate, retryAfterMs, retryPolicy, transientFailure, type RetryObservation } from "../src/inference-retry.ts";

test("only transient failures qualify and server retry hints retain their minimum", () => {
  for (const error of ["429: rate limit", "502: retry_after", "503: auth_unavailable: server_is_overloaded", "504: timeout", "520: auth_unavailable", "524: upstream timeout", "ECONNRESET", '520: {"owner_action_required":true,"error":"auth_unavailable"}', '520: {"owner_action_required":false}', '524: owner_action_required text'])
    assert(transientFailure(error), error);
  for (const error of ["401: auth_unavailable", "403: overloaded account forbidden", "400: invalid model 520 overloaded", "524: billing required", "429: insufficient_quota", "402: payment required", "invalid JSON result"])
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

test("restoration preserves outage time, server cooldown and original tightened retry limits", async () => {
  let now = 1000;
  const first = new InferenceRetryGate(retryPolicy('{"budgetMs":60000,"maxRetries":1}'), async () => {}, () => now, () => 0);

  await first.failed("503: busy", 30000);
  now += 10000;
  const waits: number[] = [];
  const restored = new InferenceRetryGate(retryPolicy(), async () => {}, () => now, () => 0, async ms => { waits.push(ms); now += ms; });

  restored.restore(first.snapshot());
  assert.equal(restored.remainingMs, 50000);
  await restored.beforeRequest(); assert.deepEqual(waits, [20000]);
  await restored.failed("503: busy");
  await assert.rejects(restored.beforeRequest(), /budget exhausted/);
  await restored.succeeded();
  assert.equal(restored.snapshot().started, null);
  const reset = new InferenceRetryGate(retryPolicy(), async () => {}, () => now);

  reset.restore(restored.snapshot()); assert.equal(reset.remainingMs, 600000);
  const expired = new InferenceRetryGate(retryPolicy(), async () => {}, () => 700000);

  expired.restore(first.snapshot()); await assert.rejects(expired.beforeRequest(), /budget exhausted/);
});

test("malformed or future-clock recovery state fails closed and cannot replace an active episode", async () => {
  const gate = new InferenceRetryGate(retryPolicy(), async () => {}, () => 1000, () => 0);
  const state = gate.snapshot();

  for (const invalid of [null, {}, { ...state, extra: true }, { ...state, observedAt: 1001 }, { ...state, failures: -1 },
    { ...state, started: 100, deadline: 700000, failures: 1 }, { ...state, retryLimit: 99 }, { ...state, started: 100, failures: 1 }]) {
    assert.throws(() => gate.restore(invalid), /Invalid inference recovery/);
  }

  await gate.failed("503: busy");
  assert.throws(() => gate.restore(state), /active inference recovery/);
});

test("tightening and persisting an episode survives a later relaxed restart", async () => {
  let now = 1000;
  const first = new InferenceRetryGate(retryPolicy(), async () => {}, () => now, () => 0);

  await first.failed("503: busy");
  const tightened = new InferenceRetryGate(retryPolicy('{"budgetMs":60000}'), async () => {}, () => now);

  tightened.restore(first.snapshot());
  assert.equal(tightened.snapshot().deadline, 61000);
  now = 62000;
  const relaxed = new InferenceRetryGate(retryPolicy(), async () => {}, () => now);

  relaxed.restore(JSON.parse(JSON.stringify(tightened.snapshot())));
  assert.equal(relaxed.remainingMs, -1000);
  await assert.rejects(relaxed.beforeRequest(), /budget exhausted/);
});
