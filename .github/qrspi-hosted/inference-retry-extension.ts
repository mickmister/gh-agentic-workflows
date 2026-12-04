import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { InferenceRetryGate, retryAfterMs, retryPolicy } from "./inference-retry.ts";

export default async function(pi: ExtensionAPI) {
  const dir = process.env.PI_CODING_AGENT_DIR!;
  const policy = retryPolicy(await readFile(process.env.WORKFLOW_INFERENCE_RETRY_POLICY_FILE!, "utf8"));
  const gate = new InferenceRetryGate(policy, async value => {
    // Compact private diagnostics; no request payloads, headers, errors or secrets.
    await appendFile(join(dir, "inference-retry.jsonl"), JSON.stringify({ timestamp: new Date().toISOString(), ...value }) + "\n", { mode: 0o600 });
  });
  let serverDelay = 0, timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => { clearTimeout(timer); timer = undefined; };
  pi.on("after_provider_response", event => { serverDelay = [408, 429, 500, 502, 503, 504, 529].includes(event.status) ? retryAfterMs(event.headers["retry-after"]) : 0; });
  pi.on("message_end", async (event, ctx) => {
    if (event.message.role !== "assistant") return;
    if (event.message.stopReason === "error") {
      if (await gate.failed(event.message.errorMessage ?? "", serverDelay)) {
        clear(); timer = setTimeout(() => ctx.abort(), Math.max(1, gate.remainingMs)); timer.unref();
      }
    } else if (event.message.stopReason !== "aborted") { clear(); await gate.succeeded(); }
    serverDelay = 0;
  });
  pi.on("before_provider_request", async (_event, ctx) => {
    try { await gate.beforeRequest(ctx.signal); }
    catch (error) { ctx.abort(); throw error; }
  });
  pi.on("session_shutdown", clear);
}
