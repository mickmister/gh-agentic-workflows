import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runDevelopment } from "../../../agent-workflows/qrspi/helpers/development-run.ts";
import { Sources } from "../../../agent-workflows/qrspi/helpers/source-tasks.ts";
import { localGit } from "../../../packages/workflow-runtime/src/workspace-files.ts";
import { ExecutionEvidence } from "../../../agent-workflows/qrspi/helpers/execution-evidence.ts";

test("native result completion resumes exact sessions, denies task effects and preserves rejection", { timeout: 180000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "result-completion-")), previous = { ...process.env };
  const app = join(home, "workspace", "app");

  await mkdir(app, { recursive: true });
  localGit(app, ["init", "-q", "-b", "main"]); await writeFile(join(app, "answer.txt"), "fixture\n");
  localGit(app, ["add", "."]); localGit(app, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "fixture"]);
  const candidate = localGit(app, ["rev-parse", "HEAD"]), marker = join(home, "verification-count");
  let failure: unknown, mode = "recover";
  const rounds = new Map<string, number>(), schemas = new Map<string, string>(), fieldCorrections = new Set<string>();
  const server = createServer((req, res) => { void (async () => {
    let body = "";

      for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body), text = JSON.stringify(payload.messages);
    const role = text.match(/Assigned role: (reviewer-[12]|tester)/)?.[1];

      assert(role);
    const key = `${mode}-${role}`, turn = rounds.get(key) ?? 0;

      rounds.set(key, turn + 1);
    const schema = JSON.stringify(payload.tools);

    if (!schemas.has(key)) schemas.set(key, schema); else assert.equal(schema, schemas.get(key), "Completion preserves tool schemas");

    const completion = text.includes("Your task turn stopped without a durable result receipt");
    const result = { candidate, approval: role === "tester" ? "reject" : "approve", summary: "Actual fixture verdict", findings: role === "tester" ? ["Known defect"] : [] };
    let tool: { name: string; args: any } | undefined, content = "Stopped without submission";

    if (role === "reviewer-1" && turn === 0) tool = { name: "agent_result_submit", args: { key: "primary", payload: result } };

    if (role === "tester" && turn === 0) tool = { name: "workspace_operation", args: { area: "verification", operation: "run", args: { commands: [[process.execPath, "-e", `require('node:fs').appendFileSync(${JSON.stringify(marker)}, 'checked\\n')`]] } } };

    const malformed = { ...result, findings: [
      { summary: "Known defect" }, { summary: "Missing integration evidence" },
      { summary: "Unqualified external prerequisite" }, { summary: "Incomplete coverage" },
    ] };

    if (role === "tester" && turn === 1) tool = { name: "agent_result_submit", args: { key: "primary", payload: malformed } };

    const hasReceipt = payload.messages.some((m: any) => m.role === "tool" && typeof m.content === "string" && m.content.includes('"receipt"'));

    if (completion && role !== "reviewer-1" && !hasReceipt) {
      const completionStart = payload.messages.findLastIndex((m: any) => m.role === "user" && JSON.stringify(m.content).includes("Your task turn stopped without a durable result receipt"));
      const completionTurn = payload.messages.slice(completionStart + 1).filter((m: any) => m.role === "assistant").length;

      if (role === "tester" && completionTurn === 0) tool = { name: "workspace_operation", args: { area: "execute", operation: "run", args: { argv: [process.execPath, "-e", `require('node:fs').writeFileSync(${JSON.stringify(join(home, "forbidden"))}, 'bad')`] } } };
      else if (mode !== "exhaust" || role !== "reviewer-2") {
        if (role === "tester") {
          assert(JSON.stringify(payload.messages[completionStart]).includes("Evaluation findings[0]: expected string up to 4000 characters"), "Completion retains the actual task-turn field error");
          assert(JSON.stringify(payload.messages[completionStart]).includes("findings is an array of at most 50 strings"), "Completion carries its mechanical contract independently of old context");

          if (completionTurn > 1) {
            const lastTool = payload.messages.findLast((m: any) => m.role === "tool");

            assert(JSON.stringify(lastTool).includes("Evaluation findings[0]: expected string up to 4000 characters"), "Correction follows precise feedback, not an unrelated-field guess");
            fieldCorrections.add(key);
          }
        }

        const corrected = { ...result, findings: malformed.findings.map(finding => finding.summary) };

        tool = { name: "agent_result_submit", args: { key: "primary", payload: role === "tester" && completionTurn === 1 ? malformed : role === "tester" ? corrected : result } };
      }
    }

    // A result tool call already present in this session needs only a normal stop.
    if (hasReceipt) tool = undefined;

    const delta = tool ? { role: "assistant", content: "", tool_calls: [{ index: 0, id: `${role}-${turn}`, type: "function", function: { name: tool.name, arguments: JSON.stringify(tool.args) } }] } : { role: "assistant", content };

    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(`data: ${JSON.stringify({ id: "fixture", choices: [{ index: 0, delta, finish_reason: tool ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`);
  })().catch(error => { failure ??= error; res.writeHead(500).end(String(error)); }); });

  await new Promise<void>(ok => server.listen(0, "127.0.0.1", ok));

  try {
    Object.assign(process.env, { INFERENCE_BASE_URL: `http://127.0.0.1:${(server.address() as any).port}/v1`, INFERENCE_API_KEY: "fixture", WORKFLOW_MODEL: "test-model" });

    for (mode of ["recover", "exhaust"]) {
      const dir = join(home, mode);

      await mkdir(dir);
      const saved = new Map<string, any>(), binding = { schemaVersion: 2 as const, workspace: "fixture", workspace_ref: "ws-fixture", process: mode, thread: "result" };
      const evidence = new ExecutionEvidence(binding, "1-1", async () => {});
      const sources = new Sources(join(home, "workspace"), dir, [{ path: "app", repository: "owner/app", branch: "refs/heads/main", commit: candidate }], {} as any, false, mode);
      const run = () => runDevelopment(dir, { schemaVersion: 2, process: mode, thread: "result", member: "app", task: "Review fixture", acceptanceCriteria: ["Inspect exact fixture"] }, sources, binding, "1-1", evidence,
        async (key, value) => { saved.set(key, structuredClone(value)); }, undefined, { reviewBase: candidate, read: async key => saved.get(key), timeoutMs: 60000 });

      try {
        if (mode === "exhaust") {
          await assert.rejects(run());
          assert.equal(saved.has("cycles/1/submissions/reviewer-2.json"), false);
          assert.equal(rounds.get("exhaust-reviewer-2"), 2, "No third completion turn");
          assert.equal(saved.get("progress.json").currentStep, "result-pending");
        } else {
           const state = await run();

          assert.equal(state.status, "exhausted");
           assert.equal(state.evaluations.find(e => e.role === "tester")?.approval, "reject");
           assert.deepEqual(state.evaluations.find(e => e.role === "tester")?.findings,
             ["Known defect", "Missing integration evidence", "Unqualified external prerequisite", "Incomplete coverage"]);
           assert(fieldCorrections.has("recover-tester"), "Actual native flow corrected four object findings using field feedback");
           assert.equal(saved.get("cycles/1/result-pending/tester.json").completionAttempts, 1);
           assert.equal(saved.get("cycles/1/result-pending/tester.json").validationError, "Evaluation findings[0]: expected string up to 4000 characters");

          for (const role of ["reviewer-1", "reviewer-2", "tester"]) {
            const native = saved.get(`cycles/1/native/${role}.json`);

            assert.equal(native.session.nativeSessionIds.length, 1);
            assert.equal(saved.get(`cycles/1/submissions/${role}.json`).binding.session, native.session.id);
          }

          assert.equal((await readFile(marker, "utf8")).trim(), "checked");
          await assert.rejects(readFile(join(home, "forbidden")), { code: "ENOENT" });
        }

        if (failure) throw failure;
      } finally { await evidence.close().catch(() => {}); }
    }
  } finally { server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok())); process.env = previous; await rm(home, { recursive: true, force: true }); }
});
