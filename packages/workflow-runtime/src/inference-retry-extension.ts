import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { InferenceRetryGate, retryAfterMs, retryPolicy, retryableHttpStatus } from "./inference-retry.ts";
import { readRetryState, writeRetryState } from "./inference-retry-state.ts";

export default async function(pi: ExtensionAPI) {
  const dir = process.env.PI_CODING_AGENT_DIR!;
  const policy = retryPolicy(await readFile(process.env.WORKFLOW_INFERENCE_RETRY_POLICY_FILE!, "utf8"));
  const scope = process.env.WORKFLOW_INFERENCE_RETRY_SCOPE!;
  let persistenceFailure: unknown;
  const gate = new InferenceRetryGate(policy, async value => {
    // Compact private diagnostics; no request payloads, headers, errors or secrets.
    try {
      await writeRetryState(dir, scope, gate.snapshot());
      await appendFile(join(dir, "inference-retry.jsonl"), JSON.stringify({ timestamp: new Date().toISOString(), ...value }) + "\n", { mode: 0o600 });
    } catch (error) { persistenceFailure ??= error;

      throw error; }
  });
  const restored = await readRetryState(dir, scope);

  if (restored !== undefined) {
    gate.restore(restored);
    // Persist tightened policy before cooldown. Termination while waiting must
    // not leave a looser episode on disk for the next process to restore.
    await writeRetryState(dir, scope, gate.snapshot());
  }

  let serverDelay = 0, timer: ReturnType<typeof setTimeout> | undefined;

  const clear = () => { clearTimeout(timer); timer = undefined; };

  const arm = (ctx: { abort(): unknown }) => {
    clear();

    if (gate.started !== undefined) {
      timer = setTimeout(() => ctx.abort(), Math.max(1, gate.remainingMs)); timer.unref();
    }
  };

  pi.on("after_provider_response", event => { serverDelay = retryableHttpStatus(event.status) ? retryAfterMs(event.headers["retry-after"]) : 0; });
  pi.on("message_end", async (event, ctx) => {
    if (event.message.role !== "assistant") return;

    if (event.message.stopReason === "error") {
      if (await gate.failed(event.message.errorMessage ?? "", serverDelay)) {
        arm(ctx);
      }
    } else if (event.message.stopReason !== "aborted") { clear(); await gate.succeeded(); }

    serverDelay = 0;
  });
  pi.on("before_provider_request", async (_event, ctx) => {
    try { if (persistenceFailure) throw persistenceFailure;

      arm(ctx); await gate.beforeRequest(ctx.signal); }
    catch (error) { ctx.abort();

      throw error; }
  });
  pi.on("session_shutdown", clear);
}
