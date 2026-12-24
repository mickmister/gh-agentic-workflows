import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { InferenceRetryGate, retryPolicy } from "../src/inference-retry.ts";
import { readRetryState, writeRetryState, retryStateFile } from "../src/inference-retry-state.ts";

test("a fresh process reads the retained outage and refuses an expired request without resetting its allowance", async () => {
  const dir = await mkdtemp(join(tmpdir(), "retry-state-")), scope = "a".repeat(64);

  try {
    assert.equal(await readRetryState(dir, scope), undefined);
    const gate = new InferenceRetryGate(retryPolicy(), async () => {}, () => 1000, () => 0);

    await gate.failed("503: private provider failure", 60000);
    await writeRetryState(dir, scope, gate.snapshot());
    assert.equal((await stat(retryStateFile(dir, scope))).mode & 0o777, 0o600);
    const script = `import { InferenceRetryGate, retryPolicy } from ${JSON.stringify(new URL("../src/inference-retry.ts", import.meta.url).href)};
      import { readRetryState } from ${JSON.stringify(new URL("../src/inference-retry-state.ts", import.meta.url).href)};
      const gate = new InferenceRetryGate(retryPolicy(), async () => {}, () => 700001);
      gate.restore(await readRetryState(${JSON.stringify(dir)}, ${JSON.stringify(scope)}));
      try { await gate.beforeRequest(); process.exitCode = 2; }
      catch (error) { if (error.message !== "Inference recovery budget exhausted") throw error; }
      console.log(JSON.stringify(gate.snapshot()));`;
    const child = await promisify(execFile)(process.execPath, ["--experimental-strip-types", "--input-type=module", "--eval", script]);
    const restored = JSON.parse(child.stdout);

    assert.equal(restored.started, 1000); assert.equal(restored.deadline, 601000); assert.equal(restored.failures, 1);
    assert.equal(await readRetryState(dir, "b".repeat(64)), undefined);
    await writeFile(retryStateFile(dir, scope), JSON.stringify({ scope: "b".repeat(64), state: gate.snapshot() }));
    await assert.rejects(readRetryState(dir, scope), /scope mismatch/);
    await writeFile(retryStateFile(dir, scope), "not json");
    await assert.rejects(readRetryState(dir, scope), SyntaxError);
    await assert.rejects(writeRetryState(join(dir, "missing"), scope, gate.snapshot()), /ENOENT/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("the native launcher rejects corrupt retained state before starting Pi, including a null episode", async () => {
  const dir = await mkdtemp(join(tmpdir(), "retry-launch-"));
  const endpoint = "http://127.0.0.1:1", model = "fixture", key = "fixture-key";
  const scope = createHash("sha256").update(JSON.stringify([endpoint, model, key, undefined, undefined])).digest("hex");

  try {
    await writeFile(join(dir, "models.json"), JSON.stringify({ providers: { hosted: { models: [{ id: model }] } } }));

    for (const state of [null, {}, { schemaVersion: 999 }]) {
      await writeFile(retryStateFile(dir, scope), JSON.stringify({ scope, state }));
      await assert.rejects(promisify(execFile)(process.execPath, ["--experimental-strip-types",
        fileURLToPath(new URL("../src/pi-launch.ts", import.meta.url)), "--version"], {
        env: { PATH: process.env.PATH, HOME: dir, PI_CODING_AGENT_DIR: dir,
          WORKFLOW_MODEL: model, INFERENCE_BASE_URL: endpoint, INFERENCE_API_KEY: key },
      }), (error: any) => error.code === 1 && /Invalid inference recovery state/.test(error.stderr) && !error.stdout.trim());
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("fractional server hints round upward and survive persistence; invalid generated state cannot replace a valid episode", async () => {
  const dir = await mkdtemp(join(tmpdir(), "retry-fraction-")), scope = "c".repeat(64);

  try {
    const policy = retryPolicy('{"baseDelayMs":1,"maxDelayMs":1,"jitterMs":0}');

    for (const headerHint of [false, true]) {
      const gate = new InferenceRetryGate(policy, async () => {}, () => 1000, () => 0);

      await gate.failed(headerHint ? "503: busy" : "503: retry_after: 1.2345", headerHint ? 1234.5 : 0);
      assert.equal(gate.snapshot().notBefore, 2235);
      await writeRetryState(dir, scope, gate.snapshot());
      const waits: number[] = [];
      const restored = new InferenceRetryGate(policy, async () => {}, () => 1000, () => 0, async ms => { waits.push(ms); });

      restored.restore(await readRetryState(dir, scope));
      await restored.beforeRequest(); assert.deepEqual(waits, [1235]);
      await assert.rejects(writeRetryState(dir, scope, { ...gate.snapshot(), notBefore: 2234.5 }), /Invalid inference recovery/);
      assert.deepEqual(await readRetryState(dir, scope), gate.snapshot());
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("active-process clock rollback cannot overwrite evidence or hide the rollback on restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "retry-rollback-")), scope = "d".repeat(64);
  let now = 80000;

  try {
    const gate = new InferenceRetryGate(retryPolicy(), async () => {}, () => now, () => 0);

    await gate.failed("503: busy");
    now = 100000;
    const original = gate.snapshot();

    await writeRetryState(dir, scope, original);
    now = 90000;
    assert.throws(() => gate.snapshot(), /clock moved backward/);
    await assert.rejects(gate.beforeRequest(), /clock moved backward/);
    await assert.rejects(gate.failed("503: busy"), /clock moved backward/);
    await assert.rejects(gate.succeeded(), /clock moved backward/);
    await assert.rejects(writeRetryState(dir, scope, { ...original, observedAt: now }), /clock moved backward/);
    assert.deepEqual(await readRetryState(dir, scope), original);
    const restarted = new InferenceRetryGate(retryPolicy(), async () => {}, () => 90001);

    assert.throws(() => restarted.restore(original), /Invalid inference recovery counters or clock/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
