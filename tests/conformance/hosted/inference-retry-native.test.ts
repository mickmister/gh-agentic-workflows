import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { specKitTurn } from "../../../agent-workflows/qrspi/helpers/spec-kit-turn.ts";
import { ExecutionEvidence } from "../../../agent-workflows/qrspi/helpers/execution-evidence.ts";

test("pinned Spec Kit/Pi survives a mid-tool outage, honors exposed retry hints and never replays acknowledged effects", { timeout: 180000 }, async () => {
  const previous = { ...process.env }, home = await mkdtemp(join(tmpdir(), "ir-"));
  let mode = "recover", requests = 0, effects = 0, failures = 0, firstError = 0, recoveredAt = 0;
  const archives: any[] = [], records: any[] = [];
  const controller = new AbortController();
  const server = createServer(async (req, res) => {
    let text = "";

    for await (const chunk of req) text += chunk;
    JSON.parse(text); requests++;

    if (requests > 1 && (mode !== "recover" || failures < 4)) {
      failures++; firstError ||= Date.now();
      res.writeHead(mode === "permanent" ? 403 : 503, { "content-type": "application/json", "retry-after": ["cancel", "budget"].includes(mode) ? "60" : "1" });
      res.end(JSON.stringify({ error: { message: mode === "permanent" ? "Forbidden: overloaded account" : "auth_unavailable: server_is_overloaded", retry_after: ["cancel", "budget"].includes(mode) ? 60 : 1 } }));

      if (mode === "cancel") setTimeout(() => controller.abort(Error("Cancel provider cooldown")), 100);

      return;
    }

    if (failures) recoveredAt = Date.now();

    const delta = requests === 1 ? { role: "assistant", content: "", tool_calls: [{ index: 0, id: "effect-once", type: "function", function: { name: "workspace_operation", arguments: '{"area":"assignment"}' } }] }
      : { role: "assistant", content: '<final-response>{"title":"Recovered","purpose":"Inspect retained effects","question":"Any findings?","body":"Original effect preserved."}' };

    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(`data: ${JSON.stringify({ id: "fixture", choices: [{ index: 0, delta, finish_reason: requests === 1 ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`);
  });

  await new Promise<void>(ok => server.listen(0, "127.0.0.1", ok));

  try {
    Object.assign(process.env, { HOME: home, INFERENCE_BASE_URL: `http://127.0.0.1:${(server.address() as any).port}/v1`, INFERENCE_API_KEY: "test",
      WORKFLOW_MODEL: "test-model", WORKFLOW_MODEL_METADATA: JSON.stringify({ "test-model": { contextWindow: 64000, maxTokens: 8192, reasoning: false } }) });

    for (mode of ["recover", "permanent", "exhaust", "budget", "cancel"]) {
      requests = effects = failures = firstError = recoveredAt = 0; archives.length = records.length = 0;
      const root = join(home, mode);

      await mkdir(root);
      process.env.WORKFLOW_INFERENCE_RETRY = JSON.stringify({ maxRetries: mode === "recover" ? 5 : 2, baseDelayMs: 1, maxDelayMs: 2, jitterMs: 0, budgetMs: mode === "cancel" ? 120000 : 10000 });
      const evidence = new ExecutionEvidence({ workspace: "fixture", workspace_ref: "ws-fixture", process: "retry", bead: "task-fixture" }, "1-1", async () => {});

      try {
        const run = () => specKitTurn(root, "Write the scoped report.",
          { docs: {} as any, prefix: "", root, home: root, artifacts: {}, pins: {}, methodology: root, sources: { writable: false } as any },
          { id: randomUUID(), parentId: null, executionId: "1-1", role: "review-author", sourceSha: "a".repeat(40) },
          async (_id, value) => { archives.push(value); }, async value => { records.push(value); }, evidence,
          { definition: "development-review", timeoutMs: 30000, signal: mode === "cancel" ? controller.signal : undefined,
            scopedTools: { call: async () => { effects++;

                return { acknowledgedEffect: effects }; } } });

        if (mode === "recover") {
          assert.equal((await run()).title, "Recovered");
          assert.equal(failures, 4, "Recovery exceeds the old three-retry ceiling");
          assert.equal(requests, 6); assert.equal(records.at(-1).status, "completed");
          const native = archives.at(-1).native.map((line: string) => JSON.parse(line));

          assert.equal(new Set(native.filter((row: any) => row.type === "session").map((row: any) => row.id)).size, 1);
          assert.equal(native.filter((row: any) => row.message?.role === "toolResult").length, 1);
          assert.equal(native.filter((row: any) => row.message?.stopReason === "error").length, 4);
          const audit = Object.entries(archives.at(-1).nativeFiles).find(([key]) => key.endsWith("/inference-retry.jsonl"));

          assert(recoveredAt - firstError >= 950, "Must not retry before the exposed server retry floor");
          assert(audit && String(audit[1]).includes('"state":"recovered"'));
          const events = String(audit[1]).trim().split("\n").map(line => JSON.parse(line));

          for (let index = 0; index < 8; index += 2) {
            assert.equal(events[index].state, "waiting-provider");
            assert.equal(events[index + 1].state, "retrying");
            assert(Date.parse(events[index + 1].timestamp) - Date.parse(events[index].timestamp) >= 950);
          }

          const settings = Object.entries(archives.at(-1).nativeFiles).find(([key]) => key.endsWith("/settings.json"));

          assert(settings); assert.equal(JSON.parse(settings[1] as string).retry.provider.maxRetries, 0);
        } else {
          await assert.rejects(run());
          assert.equal(requests, mode === "exhaust" ? 4 : 2);
          assert.equal(records.at(-1).status, "failed");
        }

        assert.equal(effects, 1, `${mode}: acknowledged tool must never run again`);
      } finally { await evidence.close(); }
    }
  } finally {
    server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok()));
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key]; Object.assign(process.env, previous);
    await rm(home, { recursive: true, force: true });
  }
});
