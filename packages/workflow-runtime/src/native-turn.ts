import { spawn } from "node:child_process";
import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { assert } from "./validation.ts";

/** Bounded exact-session native process transport. Caller owns task/completion policy. */
export function nativeTurnTransport(dir: string, native: string, completionTimeoutMs: number) {
  let bytes = 0;

  const turn = async (prompt: string, completion = false) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("./pi-launch.ts", import.meta.url)), "--mode", "json", "--print", "--session", native],
      { stdio: ["pipe", "pipe", "pipe"], detached: true });

    await writeFile(join(dir, "pi-process.json"), JSON.stringify({ pid: child.pid }), { mode: 0o600 });
    let writes = Promise.resolve(), failure: unknown, killTimer: ReturnType<typeof setTimeout> | undefined;

    const stop = () => {
      if (child.pid) try { process.kill(-child.pid, "SIGTERM"); } catch {}

      killTimer ??= setTimeout(() => { if (child.pid) try { process.kill(-child.pid, "SIGKILL"); } catch {} }, 3000);
    };

    const timer = completion ? setTimeout(() => { failure = Error("Result completion deadline exceeded"); stop(); }, completionTimeoutMs) : undefined;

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

  return turn;
}
