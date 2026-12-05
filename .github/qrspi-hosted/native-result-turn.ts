import { spawn } from "node:child_process";
import { request } from "node:http";
import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { assert } from "./core.ts";
import { executionBudgetSeconds } from "./execution-policy.ts";

/** Launcher-only control channel. Its credentials are not forwarded by pi-launch. */
export async function resultControl(operation: "prepare" | "read") {
  return new Promise<any>((resolve, reject) => {
    const req = request({ socketPath: process.env.QRSPI_RESULT_SOCKET, path: "/tool", method: "POST", timeout: executionBudgetSeconds * 1000,
      headers: { authorization: `Bearer ${process.env.QRSPI_RESULT_TOKEN}`, "content-type": "application/json" } }, res => {
      let text = "";
      res.on("data", chunk => { text += chunk; if (Buffer.byteLength(text) > 256000) req.destroy(Error("Result control response exceeds bound")); });
      res.on("error", reject); res.on("end", () => {
        try { const parsed = JSON.parse(text); assert(res.statusCode === 200 && !parsed.error, "Result pending; inspect original session and retained receipts"); resolve(parsed.value); }
        catch (error) { reject(error); }
      });
    });
    req.on("error", reject); req.on("timeout", () => req.destroy(Error("Result control deadline exceeded")));
    req.end(JSON.stringify({ name: "result_control", args: { operation }, callId: `result-${operation}` }));
  });
}

/** One native task turn and at most one exact-session completion follow-up. */
export async function nativeResultTurn(dir: string, prompt: string, native: string) {
  let bytes = 0;
  const turn = async (prompt: string, completion = false) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("pi-launch.ts", import.meta.url)), "--mode", "json", "--print", "--session", native],
      { stdio: ["pipe", "pipe", "pipe"], detached: true });
    await writeFile(join(dir, "pi-process.json"), JSON.stringify({ pid: child.pid }), { mode: 0o600 });
    let writes = Promise.resolve(), failure: unknown, killTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      if (child.pid) try { process.kill(-child.pid, "SIGTERM"); } catch {}
      killTimer ??= setTimeout(() => { if (child.pid) try { process.kill(-child.pid, "SIGKILL"); } catch {} }, 3000);
    };
    const timer = completion ? setTimeout(() => { failure = Error("Result completion deadline exceeded"); stop(); }, 120000) : undefined;
    process.once("SIGTERM", stop); process.once("SIGINT", stop);
    for (const [stream, name] of [[child.stdout!, "pi-events.log"], [child.stderr!, "pi-stderr.log"]] as const) stream.on("data", chunk => {
      bytes += chunk.length;
      if (bytes > 32_000_000) { failure = Error("Native result evidence exceeds bound"); stop(); }
      else writes = writes.then(() => appendFile(join(dir, name), chunk, { mode: 0o600 })).catch(error => { failure ??= error; stop(); });
    });
    try {
      child.stdin!.on("error", error => { failure ??= error; stop(); }); child.stdin!.end(prompt);
      const code = await new Promise<number | null>((resolve, reject) => { child.once("error", reject); child.once("close", resolve); });
      await writes; assert(!failure && code === 0, "Native result turn failed");
    } finally { clearTimeout(timer); clearTimeout(killTimer); process.removeListener("SIGTERM", stop); process.removeListener("SIGINT", stop); }
  };
  await turn(prompt);
  const completion = await resultControl("prepare");
  if (completion.pending) await turn(completion.prompt, true);
  return resultControl("read");
}
