import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { once } from "node:events";
import extension from "../src/inference-retry-extension.ts";
import { InferenceRetryGate, retryPolicy } from "../src/inference-retry.ts";
import { readRetryState, writeRetryState } from "../src/inference-retry-state.ts";

test("a restored extension aborts a quiet request at the retained episode deadline", async () => {
  const dir = await mkdtemp(join(tmpdir(), "retry-timer-")), scope = "e".repeat(64);
  const keys = ["PI_CODING_AGENT_DIR", "WORKFLOW_INFERENCE_RETRY_POLICY_FILE", "WORKFLOW_INFERENCE_RETRY_SCOPE"];
  const previous = keys.map(key => process.env[key]);
  const handlers: Record<string, (...args: any[]) => any> = {};

  try {
    const policy = retryPolicy('{"budgetMs":1000,"baseDelayMs":1,"maxDelayMs":1,"jitterMs":0}');
    const gate = new InferenceRetryGate(policy, async () => {});

    await gate.failed("503: busy");
    const deadline = gate.snapshot().deadline!;

    await writeRetryState(dir, scope, gate.snapshot());
    await writeFile(join(dir, "policy.json"), JSON.stringify(policy));
    Object.assign(process.env, { PI_CODING_AGENT_DIR: dir, WORKFLOW_INFERENCE_RETRY_POLICY_FILE: join(dir, "policy.json"), WORKFLOW_INFERENCE_RETRY_SCOPE: scope });
    await extension({ on: (name: string, handler: any) => { handlers[name] = handler; } } as any);
    const controller = new AbortController();
    const ctx = { signal: controller.signal, abort: () => controller.abort() };

    await handlers.before_provider_request({}, ctx);
    assert(!controller.signal.aborted, "Cooldown ends before the quiet provider request begins");
    let watchdog: ReturnType<typeof setTimeout> | undefined;

    try {
      await Promise.race([once(controller.signal, "abort"), new Promise((_, reject) => { watchdog = setTimeout(() => reject(Error("Restored deadline did not abort quiet request")), 3000); })]);
    } finally { clearTimeout(watchdog); }

    assert(Date.now() >= deadline, "Restored cancellation does not fire before the retained deadline");
  } finally {
    handlers.session_shutdown?.();
    keys.forEach((key, i) => { if (previous[i] === undefined) delete process.env[key]; else process.env[key] = previous[i]; });
    await rm(dir, { recursive: true, force: true });
  }
});

test("termination during restored cooldown leaves tightened state durable for the next process", async () => {
  const dir = await mkdtemp(join(tmpdir(), "retry-killed-wait-")), scope = "f".repeat(64);
  let child: ReturnType<typeof spawn> | undefined;

  try {
    const gate = new InferenceRetryGate(retryPolicy(), async () => {});

    await gate.failed("503: busy", 4000);
    const original = gate.snapshot();

    await writeRetryState(dir, scope, original);
    await writeFile(join(dir, "policy.json"), JSON.stringify(retryPolicy('{"budgetMs":5000,"maxRetries":1}')));
    const script = `import extension from ${JSON.stringify(new URL("../src/inference-retry-extension.ts", import.meta.url).href)};
      const handlers={};await extension({on:(name,handler)=>handlers[name]=handler});
      const controller=new AbortController();
      const waiting=handlers.before_provider_request({}, {signal:controller.signal,abort:()=>controller.abort()});
      console.log("waiting");await waiting;console.log("request");`;

    child = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "--eval", script], {
      env: { PATH: process.env.PATH, PI_CODING_AGENT_DIR: dir, WORKFLOW_INFERENCE_RETRY_POLICY_FILE: join(dir, "policy.json"), WORKFLOW_INFERENCE_RETRY_SCOPE: scope },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const closed = once(child, "close");
    let stdout = "", stderr = "";

    child.stderr!.on("data", chunk => { stderr += chunk; });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { child!.kill("SIGKILL"); reject(Error("Cooldown child startup exceeded bound")); }, 15000);

      child!.once("error", error => { clearTimeout(timer); reject(error); });
      child!.once("close", () => { clearTimeout(timer);

        if (!stdout.includes("waiting")) reject(Error(`Child failed before cooldown: ${stderr}`)); });
      child!.stdout!.on("data", chunk => { stdout += chunk;

        if (stdout.includes("waiting")) { clearTimeout(timer); resolve(); } });
    });
    child.kill("SIGKILL"); await closed;
    assert(!stdout.includes("request"), "Termination happens before another provider request");
    const retained = await readRetryState(dir, scope);

    assert.equal(retained!.deadline, original.started! + 5000);
    assert.equal(retained!.retryLimit, 1);
    const relaxed = new InferenceRetryGate(retryPolicy(), async () => {}, () => retained!.deadline! + 1);

    relaxed.restore(retained);
    await assert.rejects(relaxed.beforeRequest(), /budget exhausted/);
  } finally { child?.kill("SIGKILL"); await rm(dir, { recursive: true, force: true }); }
});
