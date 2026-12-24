import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, rmSync, readdirSync, writeFileSync, appendFileSync, chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { specKitTurn } from "../../../agent-workflows/qrspi/helpers/spec-kit-turn.ts";
import { workspaceTurn } from "../../../agent-workflows/qrspi/helpers/workspace-turn.ts";
import { ExecutionEvidence } from "../../../agent-workflows/qrspi/helpers/execution-evidence.ts";
import { reviewEvidenceTools, authorDevelopmentReview } from "../../../agent-workflows/qrspi/helpers/development-review.ts";
import type { DevelopmentProgress, DevelopmentRequest } from "../../../agent-workflows/qrspi/helpers/development.ts";
import { saveTerminalEvidence } from "../../../packages/workflow-runtime/src/terminal-evidence.ts";
import { digest } from "../../../packages/workflow-runtime/src/storage.ts";

test("actual pinned Spec Kit YAML runs direct Pi with scoped tools, rejects invalid final output and cancels quiet inference", { timeout: 180000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "spec-kit-native-")), root = join(home, "workspace");

  mkdirSync(root);
  const archives: any[] = [], records: any[] = [], chunks: any[] = [];
  const artifacts: Record<string, string> = {};
  let mode = "valid", round = 0;
  const cancellation = new AbortController();
  const server = createServer(async (req, res) => {
    let body = "";

    for await (const part of req) body += part;
    const payload = JSON.parse(body);

    assert.equal(payload.tools.length, mode === "author" ? 2 : 1); assert.equal(payload.tools[0].function.name, "workspace_operation");
    const turn = round++;

    if (mode === "cancel") { setTimeout(() => cancellation.abort(new Error("Cancel direct Pi fixture")), 50);

      return; }

    if (mode === "timeout") return;

    let delta: any, finish = "stop";

    if (mode === "valid" && turn < 2 || (mode === "review" || mode === "author") && turn === 0) {
      finish = "tool_calls";
      const args = mode === "author" ? { area: "assignment" } : mode === "review" ? { area: "evidence", operation: "read", args: { name: "source-vector.json" } } : turn === 0 ? { area: "help" } : { area: "artifact", operation: "write", args: { name: "intake.md", content: "# Actual scoped fixture write\n" } };

      delta = { role: "assistant", content: "", tool_calls: [{ index: 0, id: `call-${turn}`, type: "function", function: { name: "workspace_operation", arguments: JSON.stringify(args) } }] };
    } else delta = { role: "assistant", content: mode === "valid" ? JSON.stringify({ title: "Fixture", question: "What next?", reviewArtifact: "intake.md", approvalOffered: false })
      : mode === "review" || mode === "author" ? JSON.stringify({ title: "Delivered fixture", purpose: "Review exact changes", question: "Any findings?", body: "# Changes\n\nEvidence read; deeper analysis pending." })
      : mode === "setup" ? JSON.stringify({ action: "name: fixture\nruns:\n  using: composite\n  steps: []\n", reason: "Scoped setup fixture" }) : '{"done":true}' };

    // Exercise the actual report-author adapter, not just the parser helper.
    if (mode === "author" && finish === "stop") delta.content = `<final-response>${delta.content}\n</final-response\nReport complete.`;

    if (mode === "author" && turn === 1) {
      finish = "tool_calls";
      delta = { role: "assistant", content: "", tool_calls: [{ index: 0, id: "submit-draft", type: "function", function: {
        name: "agent_result_submit", arguments: JSON.stringify({ key: "primary", payload: { title: "Delivered fixture", purpose: "Review exact changes", question: "Any findings?", body: "# Changes\n\nEvidence read; deeper analysis pending." } }) } }] };
    }

    res.writeHead(200, { "content-type": "text/event-stream" });

    for (const chunk of [{ choices: [{ index: 0, delta, finish_reason: null }] }, { choices: [{ index: 0, delta: {}, finish_reason: finish }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }]) {
      res.write(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "test-model", ...chunk })}\n\n`);
    }

    res.end("data: [DONE]\n\n");
  });

  await new Promise<void>(ok => server.listen(0, "127.0.0.1", ok));
  const previous = { ...process.env };
  const binding = { workspace: "fixture", workspace_ref: "ws-fixture", process: "spec-kit", bead: "task-fixture" };
  const evidence = new ExecutionEvidence(binding, "1-1", async (_key, value) => { chunks.push(value); });
  const run = (signal?: AbortSignal, timeoutMs?: number) => specKitTurn(home, "Use fixture capabilities and return the actual result.",
    { docs: {} as any, prefix: "", root, home, artifacts, pins: {}, methodology: root, sources: { writable: false } as any },
    { id: randomUUID(), parentId: null, executionId: "1-1", role: "orchestrator", sourceSha: "a".repeat(40) },
    async (_id, value) => { archives.push(value); }, async value => { records.push(value); }, evidence, { signal, timeoutMs });

  try {
    Object.assign(process.env, { HOME: home, INFERENCE_BASE_URL: `http://127.0.0.1:${(server.address() as any).port}/v1`, INFERENCE_API_KEY: "test",
      CF_ACCESS_CLIENT_ID: "test", CF_ACCESS_CLIENT_SECRET: "test", WORKFLOW_MODEL: "test-model", GITHUB_SHA: "a".repeat(40),
      WORKFLOW_MODEL_METADATA: JSON.stringify({ "test-model": { contextWindow: 64000, maxTokens: 8192, reasoning: false } }) });
    assert.equal((await run()).reviewArtifact, "intake.md");
    assert.match(artifacts["intake.md"], /Actual scoped/);
    assert.equal(archives[0].backend, "spec-kit"); assert.equal(JSON.parse(archives[0].engineOutput).status, "completed");
    assert.equal(archives[0].executionPolicy.timeoutMs, 21600000);
    const metadata = Object.entries(archives[0].nativeFiles).find(([name]) => name.endsWith("/model-policy.json"));

    assert(metadata, "Actual Pi launch must retain selected-model provenance");
    assert.equal(JSON.parse(metadata[1] as string).source, "operator-configured");
    assert.equal(JSON.parse(metadata[1] as string).definition.maxTokens, 8192);
    assert(archives[0].native.some((line: string) => JSON.parse(line).message?.role === "assistant"));
    assert.equal(records.at(-1).status, "completed"); assert.equal(records.at(-1).nativeSessionIds.length, 1);
    assert(chunks.flatMap(c => c.events ?? []).some(e => e.kind === "native"));
    const live = chunks.flatMap(c => c.events ?? []).filter(e => e.kind === "pi");

    assert(live.some(e => e.data.event.type === "message_update"));
    assert(live.some(e => e.data.event.type === "tool_execution_start"));
    assert(live.every(e => e.sessionId === records[0].id && ["pi-events.log", "capture"].includes(e.data.source)));
    assert(!chunks.flatMap(c => c.events ?? []).some(e => e.kind === "acp"));
    mode = "setup"; round = 0;
    const setup = await workspaceTurn(home, "Return the assigned setup action and reason.",
      { docs: {} as any, prefix: "", root, home, artifacts, pins: {}, methodology: root, sources: { writable: false } as any,
        worker: { id: "recipe", role: "setup-author", task: "recipe", access: "read", prompt: "Fixture setup" } },
      { id: randomUUID(), parentId: null, executionId: "1-1", role: "setup-author", sourceSha: "a".repeat(40) },
      async (_id, value) => { archives.push(value); }, async value => { records.push(value); }, evidence, { timeoutMs: 60000 });

    assert.equal(setup.reason, "Scoped setup fixture");
    assert.equal(round, 1); assert.equal(archives.at(-1).backend, "spec-kit");
    assert.equal(JSON.parse(archives.at(-1).engineOutput).workflow_id, "workspace-setup-author");
    mode = "review"; round = 0;
    const capabilities = reviewEvidenceTools({}, async name => ({ name, candidate: "b".repeat(40) }), false);
    const review = await specKitTurn(home, "Write the scoped delivery review.",
      { docs: {} as any, prefix: "", root, home, artifacts, pins: {}, methodology: root, sources: { writable: false } as any },
      { id: randomUUID(), parentId: null, executionId: "1-1", role: "review-author", sourceSha: "a".repeat(40) },
      async (_id, value) => { archives.push(value); }, async value => { records.push(value); }, evidence,
      { definition: "development-review", scopedTools: capabilities, timeoutMs: 60000 });

    assert.equal(review.title, "Delivered fixture"); assert.equal(round, 2);
    assert.equal(JSON.parse(archives.at(-1).engineOutput).workflow_id, "development-review");
    assert(capabilities.coverage.has("source-vector.json"));
    assert.equal(Object.keys(archives.at(-1).nativeFiles).some(name => name.endsWith("/pi-events.log")), false);
    assert.equal(archives.at(-1).piEventsEvidence.kind, "pi");
    mode = "author"; round = 0;
    const request: DevelopmentRequest = { schemaVersion: 2, process: "report-fixture", thread: "fixture", member: "repo", task: "Deliver fixture", acceptanceCriteria: ["Review exact source"], reviewers: 3 };
    const state: DevelopmentProgress = { schemaVersion: 1, methodology: "implement-review-test", binding, executionId: "1-1", status: "accepted", cycle: 1, maxCycles: 4,
      currentStep: "deliver", nextStep: "review", candidate: "b".repeat(40), evaluations: [], history: [] };
    const saved = new Map<string, any>();
    const readEvidence = async (name: string) => name === "source-vector.json" ? { members: [{ repository: "owner/repo", commit: "a".repeat(40) }] } : saved.get(name);
    const authored = await authorDevelopmentReview({ home, docs: {} as any, request, state,
      delivery: { status: "blocked", reason: "fixture", receipts: [] }, evidence,
      read: readEvidence,
      save: async (name, value) => { saved.set(name, value); } });

    assert.equal(authored.title, "Delivered fixture"); assert.equal(round, 3);
    assert.equal(saved.get("review-author/native.json").native.map((line: string) => JSON.parse(line))
      .filter((row: any) => row.message?.role === "assistant").at(-1).message.content
      .filter((part: any) => part.type === "text").map((part: any) => part.text).join("").includes("</final-response>"), false);
    assert.deepEqual(saved.get("review-author/draft.json").coverage, ["source-vector.json"]);
    round = 0; saved.clear();
    await assert.rejects(authorDevelopmentReview({ home, docs: {} as any, request, state,
      delivery: { status: "blocked", reason: "fixture", receipts: [] }, evidence,
      read: readEvidence,
      save: async (name, value) => {
        saved.set(name, value);

        if (name === "review-author/draft.json") {
          assert(!saved.has("review-author/native.json"), "Draft must be durable before whole-session archival");
          const dir = readdirSync(home).find(name => name.startsWith("spec-kit-"));

          assert(dir);
          writeFileSync(join(home, dir, "archive-too-large.log"), "x".repeat(2_000_001));
        }
      } }), /Bound exceeded: native evidence/);
    assert.equal(round, 3, "Archive failure must not replay inference");
    assert.equal(saved.get("review-author/draft.json").title, "Delivered fixture");
    assert.equal(saved.get("review-author/session-failed.json").status, "failed");
    assert.equal(saved.get("review-author/native.json").session.status, "failed");
    round = 0; saved.clear();
    let rejectUpload = false;
    const uploadError = Error("original private stdout upload failed");
    const unavailable = new ExecutionEvidence(binding, "2-1", async () => { if (rejectUpload) throw uploadError; });

    try {
      await assert.rejects(authorDevelopmentReview({ home, docs: {} as any, request, state: { ...state, executionId: "2-1" },
        delivery: { status: "blocked", reason: "fixture", receipts: [] }, evidence: unavailable,
        read: readEvidence,
        save: async (name, value) => {
          saved.set(name, value);

          if (name === "review-author/draft.json") {
            rejectUpload = true;
            const dir = readdirSync(home).find(name => name.startsWith("spec-kit-"));

            assert(dir);
            appendFileSync(join(home, dir, "pi-events.log"), JSON.stringify({ type: "fixture_stdout_upload_failure" }) + "\n");
          }
        } }), error => error === uploadError);
      assert.equal(round, 3, "Failed stdout publication must not replay inference");
      assert.equal(saved.get("review-author/draft.json").title, "Delivered fixture");
      assert.equal(saved.get("review-author/session-failed.json").status, "failed");
      assert.equal(saved.get("review-author/native.json").failure, uploadError.message);
    } finally { await unavailable.close().catch(() => {}); }

    round = 0; saved.clear();
    const previousSpecify = process.env.QRSPI_SPECIFY;
    const specify = previousSpecify ?? fileURLToPath(new URL("../../../toolchains/spec-kit/.venv/bin/specify", import.meta.url));
    const delayed = join(home, "delayed-specify.mjs");
    // Run the actual pinned engine, then hold only the outer process open. This
    // exposes the real live-poll race after result.json exists but before the
    // parent's engine-exit continuation can persist it.
    const observedFault = join(home, "live-fault-observed");

    writeFileSync(delayed, `#!/usr/bin/env node\nimport {spawn} from 'node:child_process';import {appendFileSync,existsSync} from 'node:fs';const child=spawn(${JSON.stringify(specify)},process.argv.slice(2),{stdio:'inherit'});child.on('error',()=>process.exit(1));child.on('close',code=>{const timer=setInterval(()=>{if(existsSync(${JSON.stringify(observedFault)})){clearInterval(timer);process.exit(code??1);}appendFileSync('pi-events.log',JSON.stringify({type:'fixture_settlement_heartbeat'})+'\\n');},50);});\n`);
    chmodSync(delayed, 0o700); process.env.QRSPI_SPECIFY = delayed;
    const earlyError = Error("original live stdout failure before draft persistence");
    const earlierTurns = new Set(readdirSync(home));
    let failedBeforePersist = false;
    const early = new ExecutionEvidence(binding, "3-1", async () => {
      const dir = readdirSync(home).find(name => name.startsWith("spec-kit-") && !earlierTurns.has(name));

      if (dir && existsSync(join(home, dir, "result.json")) && !saved.has("review-author/draft.json")) {
        failedBeforePersist = true; writeFileSync(observedFault, "observed");

        throw earlyError;
      }
    });

    try {
      await assert.rejects(authorDevelopmentReview({ home, docs: {} as any, request, state: { ...state, executionId: "3-1" },
        delivery: { status: "blocked", reason: "fixture", receipts: [] }, evidence: early,
        read: readEvidence,
        save: async (name, value) => { saved.set(name, value); } }), error => error === earlyError);
      assert(failedBeforePersist, "Failure must precede the persistence callback with a real local result already present");
      assert.equal(saved.get("review-author/draft.json").title, "Delivered fixture");
      assert.equal(saved.get("review-author/session-failed.json").status, "failed");
      assert.equal(saved.get("review-author/native.json").resultPersisted, true);
      assert.equal(saved.get("review-author/native.json").failure, earlyError.message);
      assert.equal(round, 3, "Recovering a validated local draft must not replay inference");
    } finally {
      await early.close().catch(() => {});

      if (previousSpecify === undefined) delete process.env.QRSPI_SPECIFY; else process.env.QRSPI_SPECIFY = previousSpecify;
    }

    mode = "invalid"; round = 0;

    for (const stage of ["persist", "archive", "record", "deadline"] as const) {
      mode = "review"; round = 0;
      const late = new AbortController(), reason = Error(`Late settlement cancellation during ${stage}`);
      let persisted = false;
      let retained: { value: any; etag: string } | undefined;
      const storage = {
        read: async () => retained,
        put: async (_key: string, value: unknown, condition?: { create: true } | { etag: string }) => {
          if (condition && "create" in condition) assert(!retained, "Production archives reject duplicate create-only writes");

          if (condition && "etag" in condition) assert.equal(condition.etag, retained?.etag);

          retained = { value: structuredClone(value), etag: digest(value) };

          return retained;
        },
      };
      const capabilities = reviewEvidenceTools({}, async name => ({ name, candidate: "b".repeat(40) }), false);

      await assert.rejects(specKitTurn(home, "Write the scoped delivery review.",
        { docs: {} as any, prefix: "", root, home, artifacts, pins: {}, methodology: root, sources: { writable: false } as any },
        { id: randomUUID(), parentId: null, executionId: "1-1", role: "review-author", sourceSha: "a".repeat(40) },
        async (_id, value: any) => {
          await saveTerminalEvidence(storage, "native.json", value, "session");
          archives.push(value);

          if (stage === "archive" && value.session.status === "completed") { late.abort(reason); await new Promise(ok => setTimeout(ok, 20)); }
        }, async value => {
          records.push(value);

          if (stage === "record" && value.status === "completed") { late.abort(reason); await new Promise(ok => setTimeout(ok, 20)); }
        }, evidence, { definition: "development-review", scopedTools: capabilities, signal: late.signal,
          // Allow real native startup under the full concurrent suite; this
          // case tests cancellation during persistence, not startup latency.
          timeoutMs: stage === "deadline" ? 30000 : undefined,
          persistResult: async () => {
            persisted = true;

            if (stage === "persist") { late.abort(reason); await new Promise(ok => setTimeout(ok, 20)); }

            if (stage === "deadline") await new Promise(ok => setTimeout(ok, 31000));
          } }), stage === "deadline" ? /Spec Kit outer execution deadline exceeded/ : error => error === reason);
      assert(persisted, `${stage} failure must occur after actual native inference and local result settlement`);
      assert.equal(archives.at(-1).session.status, "failed", `${stage} must supersede provisional native success`);
      assert.equal(retained!.value.session.status, "failed", `${stage} must use the supported conditional production archive contract`);
      assert.equal(records.at(-1).status, "failed", `${stage} must not retain an eligible terminal receipt`);
    }

    mode = "invalid"; round = 0;
    await assert.rejects(run(), /Spec Kit workflow failed/); assert.equal(round, 1, "invalid native final output must not be replayed");
    assert.equal(records.at(-1).status, "failed");
    mode = "timeout"; round = 0;
    // Native startup exceeded five seconds on this runner. Preserve the actual
    // quiet-inference timeout assertion with startup headroom, rather than allow
    // a timeout before the synthetic provider has even been reached.
    await assert.rejects(run(undefined, 15000), /Spec Kit outer execution deadline exceeded \(15000 ms\)/);
    assert(round > 0, "Actual pinned engine must reach quiet inference before outer timeout");
    assert.equal(records.at(-1).status, "failed");
    assert.equal(archives.at(-1).executionPolicy.timeoutMs, 15000);
    mode = "cancel"; round = 0;
    await assert.rejects(run(cancellation.signal), /Cancel direct Pi fixture/);
    assert.equal(records.at(-1).status, "failed");
  } finally {
    server.closeAllConnections(); await evidence.close(); await new Promise<void>(ok => server.close(() => ok()));
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key]; Object.assign(process.env, previous);
    rmSync(home, { recursive: true, force: true });
  }
});
