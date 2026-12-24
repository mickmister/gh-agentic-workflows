import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { authorDevelopmentReview } from "../../../agent-workflows/qrspi/helpers/development-review.ts";
import { ExecutionEvidence } from "../../../agent-workflows/qrspi/helpers/execution-evidence.ts";
import type { DevelopmentProgress } from "../../../agent-workflows/qrspi/helpers/development.ts";

test("report authors recover missing submissions in the originating session without publication or task replay", { timeout: 90000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "report-result-")), previous = { ...process.env }, saved = new Map<string, any>();
  const body = "# Delivered changes\n\nThe candidate remains rejected; no delivery is claimed.";
  let calls = 0, firstSchema: string | undefined, failure: unknown;
  const server = createServer((req, res) => { void (async () => {
    let text = "";

      for await (const part of req) text += part;
    const payload = JSON.parse(text), turn = calls++, schema = JSON.stringify(payload.tools);

    firstSchema ??= schema; assert.equal(schema, firstSchema);
    let name: string | undefined, args: any, content = "I have finished the report.";

    if (turn === 0) { name = "workspace_operation"; args = { area: "assignment" }; }

    if (turn === 2) {
      assert(JSON.stringify(payload.messages).includes("without a durable result receipt"));
      name = "workspace_operation"; args = { area: "assignment" }; // denied during completion, despite unchanged schema
    }

    if (turn === 3) {
      assert(JSON.stringify(payload.messages).includes("execution-error"));
      name = "agent_result_submit"; args = { key: "primary", payload: { title: "Candidate rejected", purpose: "Describe retained outcome", question: "What next?", body } };
    }

    if (turn === 4) content = "Later prose must not replace the report.";

    const delta = name ? { role: "assistant", content: "", tool_calls: [{ index: 0, id: `report-${turn}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] } : { role: "assistant", content };

    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(`data: ${JSON.stringify({ id: "fixture", choices: [{ index: 0, delta, finish_reason: name ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`);
  })().catch(error => { failure ??= error; res.writeHead(500).end("Fixture failure"); }); });

  await new Promise<void>(ok => server.listen(0, "127.0.0.1", ok));
  const binding = { schemaVersion: 2 as const, workspace: "fixture", workspace_ref: "fixture", process: "report", thread: "report" };
  const evidence = new ExecutionEvidence(binding, "1-1", async () => {});

  try {
    Object.assign(process.env, { INFERENCE_BASE_URL: `http://127.0.0.1:${(server.address() as any).port}/v1`, INFERENCE_API_KEY: "fixture", WORKFLOW_MODEL: "test-model", GITHUB_SHA: "a".repeat(40) });
    const state: DevelopmentProgress = { schemaVersion: 1, methodology: "review-test", binding, executionId: "1-1", status: "exhausted", cycle: 1, maxCycles: 1,
      currentStep: "findings-recorded", nextStep: "report", candidate: "b".repeat(40), evaluations: [], history: [] };
    const result = await authorDevelopmentReview({ home, docs: {} as any,
      request: { schemaVersion: 2, process: "report", thread: "report", member: "repo", task: "Review", acceptanceCriteria: ["Exact candidate"] }, state,
      delivery: { status: "blocked", reason: "candidate-not-accepted", receipts: [] }, evidence,
      save: async (key, value) => { saved.set(key, structuredClone(value)); },
      read: async key => key === "source-vector.json" ? { members: [{ repository: "owner/repo", commit: state.candidate }] } : saved.get(key) });

    assert.equal(result.body, body); assert.equal(calls, 5);
    assert.equal(saved.get("review-author/result-pending.json").completionAttempts, 1);
    const archive = saved.get("review-author/native.json");

    assert.equal(archive.session.nativeSessionIds.length, 1); assert.equal(archive.session.status, "completed");
    assert.equal(saved.get("review-author/submission.json").payload.body, body);
    assert.equal(saved.has("delivery.json"), false);

    if (failure) throw failure;
  } finally { await evidence.close(); server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok())); process.env = previous; await rm(home, { recursive: true, force: true }); }
});
