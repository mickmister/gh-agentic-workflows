import { workspaceLaunchConfig } from './launch-config.ts';
import { nativeTurnTransport } from "../../../packages/workflow-runtime/src/native-turn.ts";
import { request } from "node:http";
import { assert } from "../../../packages/workflow-runtime/src/validation.ts";
import { executionBudgetSeconds } from "./execution-policy.ts";

/** Launcher-only control channel. Its credentials are not forwarded by pi-launch. */
export async function resultControl(operation: "prepare" | "read") {
  return new Promise<any>((resolve, reject) => {
    const req = request({ socketPath: process.env.QRSPI_RESULT_SOCKET, path: "/tool", method: "POST", timeout: executionBudgetSeconds * 1000,
      headers: { authorization: `Bearer ${process.env.QRSPI_RESULT_TOKEN}`, "content-type": "application/json" } }, res => {
      let text = "";

      res.on("data", chunk => { text += chunk;

        if (Buffer.byteLength(text) > 256000) req.destroy(Error("Result control response exceeds bound")); });
      res.on("error", reject); res.on("end", () => {
        try { const parsed = JSON.parse(text);

          assert(res.statusCode === 200 && !parsed.error, "Result pending; inspect original session and retained receipts"); resolve(parsed.value); }
        catch (error) { reject(error); }
      });
    });

    req.on("error", reject); req.on("timeout", () => req.destroy(Error("Result control deadline exceeded")));
    req.end(JSON.stringify({ name: "result_control", args: { operation }, callId: `result-${operation}` }));
  });
}

/** One native task turn and at most one exact-session completion follow-up. */
export async function nativeResultTurn(dir: string, prompt: string, native: string) {
  process.env.WORKFLOW_LAUNCH_CONFIG = await workspaceLaunchConfig(dir);
  const turn = nativeTurnTransport(dir, native, 120000);

  await turn(prompt);
  const completion = await resultControl("prepare");

  if (completion.pending) await turn(completion.prompt, true);

  return resultControl("read");
}
