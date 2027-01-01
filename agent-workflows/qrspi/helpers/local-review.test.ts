import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { localReview } from "./local-review.ts";
import { localGit } from "../../../packages/workflow-runtime/src/workspace-files.ts";
import { evaluators } from "./development.ts";

test("local pinned Spec Kit/Pi reviews use YAML-selected models, overlap, preserve source and reject missing/failed checks", { timeout: 180000 }, async () => {
  await mkdir(".test-state", { recursive: true });
  const root = await mkdtemp(resolve(".test-state/local-review-")), repository = join(root, "app");
  const previous = { ...process.env }, failures: unknown[] = [];
  const agents = evaluators.map((role, index) => ({ role, model: `pilot-model-${index}` }));
  let mode = "accepted", active = 0, maximum = 0;
  const rounds = new Map<string, number>(), arrivals: (() => void)[] = [];
  const server = createServer(async (req, res) => {
    try {
      let body = "";

      for await (const part of req) body += part;
      const payload = JSON.parse(body);
      const text = JSON.stringify(payload.messages);
      const role = text.match(/Assigned role: (reviewer-1|reviewer-2|tester)/)?.[1];

      assert(role);
      assert.equal(payload.model, agents.find(agent => agent.role === role)!.model, "Native YAML model reaches inference");
      const key = `${mode}-${role}`, round = rounds.get(key) ?? 0;

      rounds.set(key, round + 1);
      const candidate = text.replaceAll('\\"', '"').match(/"candidate":"([a-f0-9]{40})"/)?.[1];

      assert(candidate);
      let delta: any, finish = "stop";

      const tool = (area: string, operation: string, args: object) => {
        finish = "tool_calls";

        return { role: "assistant", content: "", tool_calls: [{ index: 0, id: `${role}-${round}`, type: "function",
          function: { name: "workspace_operation", arguments: JSON.stringify({ area, operation, args }) } }] };
      };

      if (round === 0) {
        active++; maximum = Math.max(maximum, active);
        await new Promise<void>(ok => { arrivals.push(ok);

          if (arrivals.length === 3) arrivals.splice(0).forEach(done => done()); });
        active--;
        delta = tool("files", "write", { path: "answer.txt", content: "unauthorized edit" });
      } else if (round === 1) {
        assert(text.includes("execution-error"), "Every evaluator is denied source writes");
        delta = tool("workspace", "read", { member: "app", path: "answer.txt" });
      } else if (role === "tester" && round === 2 && mode !== "no-checks") {
        assert(text.includes("candidate-answer"), "Pinned workspace source is readable");
        delta = tool("verification", "run", { commands: [[process.execPath, "--test", mode === "failed-checks" ? "fail.test.cjs" : "pass.test.cjs"]] });
      } else {
        if (role === "tester" && mode !== "no-checks") assert(text.includes('exitCode'), "Tester sees real command observations");

        assert(text.includes("agent_result_submit"));
        const submitted = payload.messages.some((m: any) => m.role === "tool" && String(m.content).includes('"receipt"'));

        if (submitted) delta = { role: "assistant", content: "Result submitted." };
        else {
          finish = "tool_calls";
          delta = { role: "assistant", content: "", tool_calls: [{ index: 0, id: `${role}-${round}`, type: "function", function: {
            name: "agent_result_submit", arguments: JSON.stringify({ key: "primary", payload: { candidate, approval: "approve", summary: `Independent ${role} fixture review`, findings: [] } }) } }] };
        }
      }

      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const chunk of [{ choices: [{ index: 0, delta, finish_reason: null }] }, { choices: [{ index: 0, delta: {}, finish_reason: finish }] }])
        res.write(`data: ${JSON.stringify({ id: key, model: payload.model, ...chunk })}\n\n`);
      res.end("data: [DONE]\n\n");
    } catch (error) { failures.push(error); res.writeHead(500).end("Fixture failure"); }
  });

  await new Promise<void>(ok => server.listen(0, "127.0.0.1", ok));

  try {
    Object.assign(process.env, { INFERENCE_BASE_URL: `http://127.0.0.1:${(server.address() as any).port}/v1`, INFERENCE_API_KEY: "fixture", DEVELOPMENT_NIX_CACHE_ENABLED: "false" });
    for (const key of ["WORKFLOW_MODEL", "CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET"]) delete process.env[key];
    await mkdir(repository);
    localGit(repository, ["init", "--quiet", "-b", "main"]);
    await writeFile(join(repository, "answer.txt"), "base-answer\n");
    await writeFile(join(repository, "pass.test.cjs"), "require('node:assert/strict').equal(require('node:fs').readFileSync('answer.txt','utf8'),'candidate-answer\\n');\n");
    await writeFile(join(repository, "fail.test.cjs"), "require('node:assert/strict').fail('intentional pilot failure');\n");

    const commit = () => { localGit(repository, ["add", "."]); localGit(repository, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "fixture"]);

      return localGit(repository, ["rev-parse", "HEAD"]); };

    const base = commit();

    await writeFile(join(repository, "answer.txt"), "candidate-answer\n"); const candidate = commit();

    for (mode of ["accepted", "no-checks", "failed-checks"]) {
      const output = join(root, mode);
      const result = await localReview(repository, base, output, "Review the answer change", ["The answer is correct"], agents);

      assert.equal(result.status, mode === "accepted" ? "accepted" : "exhausted");
      const state = JSON.parse(await readFile(join(output, "result.json"), "utf8"));

      assert.equal(state.methodology, "review-test"); assert.equal(state.candidate, candidate); assert.equal(state.cycle, 1);
      assert.equal(state.evaluations.length, 3); assert.equal(new Set(state.evaluations.map((e: any) => e.sessionId)).size, 3);
      assert.equal(state.history[0].testsPassed, mode === "accepted");
      assert.deepEqual((await readdir(join(output, "cycles/1/native"))).sort(), evaluators.map(role => `${role}.json`).sort());

      for (const agent of agents) {
        const native = JSON.parse(await readFile(join(output, `cycles/1/native/${agent.role}.json`), "utf8"));

        assert.equal(native.session.nativeSessionIds.length, 1);
        const allocation = JSON.parse(await readFile(join(output, `cycles/1/sessions/${agent.role}.json`), "utf8"));

        assert.equal(allocation.model, agent.model);
      }

      assert.equal(localGit(repository, ["rev-parse", "HEAD"]), candidate); assert.equal(localGit(repository, ["status", "--porcelain"]), "");
      assert.equal(localGit(repository, ["worktree", "list", "--porcelain"]).match(/^worktree /gm)?.length, 1);
      await assert.rejects(localReview(repository, base, output, "Review", ["Correct"], agents), /EEXIST/);
    }

    assert.equal(maximum, 3); assert.deepEqual(failures, []);
  } finally {
    server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok()));
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
    await rm(root, { recursive: true, force: true });
  }
});
