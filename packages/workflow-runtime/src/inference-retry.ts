import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { assert } from "./validation.ts";

export const retryDefaults = Object.freeze({ maxRetries: 8, baseDelayMs: 15000, maxDelayMs: 120000, jitterMs: 15000, budgetMs: 600000 });
export type RetryPolicy = { [Key in keyof typeof retryDefaults]: number };

/** Trusted operators may tighten limits; no workflow/model-supplied policy. */
export function retryPolicy(configuration = process.env.WORKFLOW_INFERENCE_RETRY): RetryPolicy {
  assert(configuration === undefined || configuration.length <= 2000, "Inference retry configuration exceeds bound");
  const value = configuration ? JSON.parse(configuration) : {};

  assert(value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).every(key => Object.hasOwn(retryDefaults, key)), "Invalid inference retry policy");
  const policy = { ...retryDefaults, ...value };

  for (const key of Object.keys(retryDefaults) as (keyof RetryPolicy)[])
    assert(Number.isSafeInteger(policy[key]) && policy[key] >= (key === "jitterMs" ? 0 : 1) && policy[key] <= retryDefaults[key], "Inference retry policy exceeds ceiling");
  assert(policy.baseDelayMs <= policy.maxDelayMs, "Invalid inference backoff bounds");

  return policy;
}

export async function configureInferenceRetry(dir: string) {
  const policy = retryPolicy();
  let settings: any = {};

  try { settings = JSON.parse(await readFile(join(dir, "settings.json"), "utf8")); }
  catch (error: any) { if (error.code !== "ENOENT") throw error; }

  settings.retry = { enabled: true, maxRetries: policy.maxRetries, baseDelayMs: policy.baseDelayMs,
    maxAgentDelayMs: policy.maxDelayMs, provider: { ...settings.retry?.provider, maxRetries: 0 } };
  await writeFile(join(dir, "settings.json"), JSON.stringify(settings), { mode: 0o600 });
  const file = join(dir, "inference-retry-policy.json");

  await writeFile(file, JSON.stringify(policy), { mode: 0o600 });

  return file;
}

export function retryAfterMs(value: string | undefined, now = Date.now()): number {
  if (!value || value.length > 200) return 0;

  if (/^\d+(?:\.\d+)?$/.test(value.trim())) return Number(value) * 1000;

  const date = Date.parse(value);

  return Number.isFinite(date) ? Math.max(0, date - now) : 0;
}

export function retryableHttpStatus(status: number): boolean {
  return [408, 429, 500, 502, 503, 504, 520, 524, 529].includes(status);
}

export function transientFailure(error: string): boolean {
  // Deterministic billing/quota limits remain terminal, consistent with Pi.
  // Unstructured owner_action_required text is not authenticated account state.
  if (/\b(insufficient_quota|GoUsageLimitError|FreeUsageLimitError|billing|quota exceeded|out of budget|monthly usage limit reached|available balance|subscription_sharing_(?:usage|workplace_individual_usage)_limit_exceeded)\b/i.test(error)) return false;

  // Otherwise the outer HTTP status wins over embedded status/text. Never use
  // Pi's broad text classifier to turn 401/403/input failures into retries.
  const status = error.match(/^\s*(\d{3})\b/)?.[1];

  if (status) return retryableHttpStatus(Number(status));

  return /\b(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|fetch failed|network error|socket hang up|terminated)\b/i.test(error);
}

export type RetryObservation = { state: "waiting-provider" | "retrying" | "recovered" | "exhausted" | "cancelled" | "not-retryable"; failures: number; delayMs?: number; elapsedMs: number };
export type RetryState = { schemaVersion: 1; observedAt: number; started: number | null; deadline: number | null; retryLimit: number; failures: number; notBefore: number; blocked: boolean };

export function validateRetryState(value: unknown, now = Date.now()): RetryState {
  const state = value as RetryState;

  assert(state && typeof state === "object" && !Array.isArray(state) &&
    Object.keys(state).sort().join() === "blocked,deadline,failures,notBefore,observedAt,retryLimit,schemaVersion,started" && state.schemaVersion === 1,
  "Invalid inference recovery state");
  const time = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

  assert(time(state.observedAt) && state.observedAt <= now && time(state.notBefore) &&
    time(state.failures) && state.failures <= retryDefaults.maxRetries + 1 && time(state.retryLimit) && state.retryLimit > 0 &&
    state.retryLimit <= retryDefaults.maxRetries && typeof state.blocked === "boolean", "Invalid inference recovery counters or clock");
  assert(state.started === null && state.deadline === null && state.failures === 0 && state.notBefore === 0 ||
    time(state.started) && time(state.deadline) && state.started <= state.observedAt && state.deadline > state.started &&
    state.deadline - state.started <= retryDefaults.budgetMs && state.failures > 0, "Invalid inference recovery episode");

  return state;
}

/** This gate never dispatches or retries anything. Pi owns retry selection and
 * session projection; the gate only delays its next request or aborts its budget. */
export class InferenceRetryGate {
  failures = 0;
  started: number | undefined;
  private deadline: number | undefined;
  private retryLimit: number;
  private observedAt = 0;
  notBefore = 0;
  blocked = false;
  readonly policy: RetryPolicy;
  readonly observe: (value: RetryObservation) => Promise<void>;
  readonly clock: () => number;
  readonly random: () => number;
  readonly wait: (ms: number, signal?: AbortSignal) => Promise<unknown>;
  constructor(policy: RetryPolicy, observe: (value: RetryObservation) => Promise<void>,
    clock = Date.now, random = Math.random,
    wait = (ms: number, signal?: AbortSignal) => sleep(ms, undefined, { signal })) {
    this.policy = policy; this.retryLimit = policy.maxRetries; this.observe = observe; this.clock = clock; this.random = random; this.wait = wait;
  }
  private now() {
    const now = this.clock();

    assert(Number.isSafeInteger(now) && now >= this.observedAt, "Inference recovery clock moved backward");
    this.observedAt = now;

    return now;
  }
  get remainingMs() { const now = this.now();

    return this.started === undefined ? this.policy.budgetMs : Math.min(this.started + this.policy.budgetMs, this.deadline!) - now; }
  snapshot(): RetryState {
    return { schemaVersion: 1, observedAt: this.now(), started: this.started ?? null, deadline: this.deadline ?? null, retryLimit: this.retryLimit,
      failures: this.failures, notBefore: this.notBefore, blocked: this.blocked };
  }
  restore(value: unknown) {
    const state = validateRetryState(value, this.now());

    assert(this.started === undefined && this.failures === 0 && !this.blocked, "Cannot replace an active inference recovery episode");
    this.started = state.started ?? undefined;
    this.deadline = state.deadline === null ? undefined : Math.min(state.deadline, state.started! + this.policy.budgetMs);
    this.retryLimit = Math.min(this.policy.maxRetries, state.retryLimit);
    this.failures = state.failures; this.notBefore = state.notBefore; this.blocked = state.blocked;
  }
  async failed(error: string, serverDelayMs = 0) {
    const now = this.now();

    if (!transientFailure(error)) {
      this.blocked = true;
      await this.observe({ state: "not-retryable", failures: this.failures, elapsedMs: this.started === undefined ? 0 : now - this.started });

      return false;
    }

    this.started ??= now; this.deadline ??= this.started + this.policy.budgetMs; this.failures++;
    const hint = error.match(/["']?retry[_-]after["']?\s*[:=]\s*(\d+(?:\.\d+)?)/i)?.[1];
    const backoff = Math.min(this.policy.maxDelayMs, this.policy.baseDelayMs * 2 ** (this.failures - 1));
    const delayMs = Math.max(backoff, serverDelayMs, hint ? Number(hint) * 1000 : 0) + Math.floor(this.random() * this.policy.jitterMs);

    // Keep the full server minimum, rounded upward to restorable integer ms.
    this.notBefore = Math.ceil(now + delayMs);
    const exhausted = this.failures > this.retryLimit || delayMs >= this.remainingMs;

    await this.observe({ state: exhausted ? "exhausted" : "waiting-provider", failures: this.failures, delayMs, elapsedMs: this.now() - this.started });

    return true;
  }
  async beforeRequest(signal?: AbortSignal) {
    const now = this.now();

    assert(!this.blocked, "Inference failure is not retryable");

    if (this.started === undefined) return;

    const delayMs = Math.max(0, this.notBefore - now);

    if (this.failures > this.retryLimit || delayMs >= this.remainingMs || this.remainingMs <= 0) {
      await this.observe({ state: "exhausted", failures: this.failures, elapsedMs: this.now() - this.started });

      throw Error("Inference recovery budget exhausted");
    }

    try { signal?.throwIfAborted();

      if (delayMs) await this.wait(delayMs, signal);

      signal?.throwIfAborted(); }
    catch (error) {
      await this.observe({ state: "cancelled", failures: this.failures, elapsedMs: this.now() - this.started });

      throw error;
    }

    assert(this.remainingMs > 0, "Inference recovery budget exhausted");
    await this.observe({ state: "retrying", failures: this.failures, elapsedMs: this.now() - this.started });
  }
  async succeeded() {
    const now = this.now();
    const observation = this.started === undefined ? undefined : { state: "recovered" as const, failures: this.failures, elapsedMs: now - this.started };

    this.started = undefined; this.deadline = undefined; this.retryLimit = this.policy.maxRetries; this.failures = 0; this.notBefore = 0; this.blocked = false;

    if (observation) await this.observe(observation);
  }
}
