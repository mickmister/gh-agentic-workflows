import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { configurePi } from "./pi.ts";
import { sealPrimary, primaryEntry } from "./results-primary.ts";

test("pinned native Spec Kit/Pi preserves original session prefix and serialized schemas; host blocks forbidden continuation calls", { timeout: 90000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "session-phase-"));
  const previous = { ...process.env };
  const payloads: any[] = [];
  let mode = "primary";
  const server = createServer(async (req, res) => {
    let body = ""; for await (const part of req) body += part;
    payloads.push(JSON.parse(body));
    const tool = mode === "forbidden";
    res.writeHead(200, { "content-type": "text/event-stream" });
    const delta = tool ? { role: "assistant", content: "", tool_calls: [{ index: 0, id: "forbidden", type: "function", function: { name: "workspace_operation", arguments: '{"area":"execute","operation":"run","args":{"argv":["false"]}}' } }] }
      : { role: "assistant", content: mode === "primary" ? '<final-response>{"approval":"reject"}' : "Diagnostic notes only" };
    for (const chunk of [{ choices: [{ index: 0, delta, finish_reason: null }] }, { choices: [{ index: 0, delta: {}, finish_reason: tool ? "tool_calls" : "stop" }] }])
      res.write(`data: ${JSON.stringify({ id: "synthetic", object: "chat.completion.chunk", created: 1, model: "test-model", ...chunk })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>(ok => server.listen(0, "127.0.0.1", ok));
  try {
    Object.assign(process.env, { INFERENCE_BASE_URL: `http://127.0.0.1:${(server.address() as any).port}/v1`, INFERENCE_API_KEY: "synthetic", WORKFLOW_MODEL: "test-model",
      WORKFLOW_MODEL_METADATA: '{"test-model":{"contextWindow":64000,"maxTokens":4096,"reasoning":false}}' });
    delete process.env.CF_ACCESS_CLIENT_ID; delete process.env.CF_ACCESS_CLIENT_SECRET;
    await configurePi(home, { setEnvironment: false });
    const dir = join(home, "pi"), sessionFile = join(dir, "sessions", "original.jsonl"); await mkdir(join(dir, "sessions"));
    const launcher = resolve("pi-launch.ts"), specify = resolve("../qrspi-spec-kit/.venv/bin/specify");
    // Real native shell steps, no substitute engine. Every phase names the same explicit file.
    const yaml = join(home, "witness.yml");
    await writeFile(yaml, `schema_version: '1.0'\nworkflow:\n  id: original-session-witness\n  name: Original session witness\n  version: 0.1.0\nsteps:\n  - id: native\n    type: shell\n    strict: true\n    timeout: 30\n    run: node --experimental-strip-types "${launcher}" --mode json --print --session "${sessionFile}" "Primary or selected diagnostic phase"\n`);
    const run = async (policy?: string) => {
      const env = { ...process.env, HOME: home, PI_CODING_AGENT_DIR: dir, QRSPI_TOOL_SOCKET: join(home, "must-not-connect"), QRSPI_TOOL_TOKEN: "synthetic", WORKSPACE_AGENT_ROLE: "worker" };
      if (policy) Object.assign(env, { WORKFLOW_SESSION_PHASE: policy });
      const child = spawn(specify, ["workflow", "run", yaml, "--json"], { cwd: home, env, stdio: ["ignore", "pipe", "pipe"] });
      let output = "", errors = "";
      child.stdout.on("data", data => { output += data; }); child.stderr.on("data", data => { errors += data; });
      const timer = setTimeout(() => child.kill("SIGKILL"), 35000);
      try { const code = await new Promise((ok, fail) => { child.once("error", fail); child.once("close", ok); }); return { code, output, errors }; }
      finally { clearTimeout(timer); }
    };
    let execution = await run(); assert.equal(execution.code, 0, execution.errors + execution.output);
    assert.equal(JSON.parse(execution.output).status, "completed");
    const before = await readFile(sessionFile, "utf8"), rows = before.trim().split("\n"), entries = rows.map(line => JSON.parse(line));
    const nativeId = entries[0].id, entryId = entries.filter(row => row.type === "message" && row.message?.role === "assistant").at(-1).id;
    const identity = { session: { id: "original", parentId: null, executionId: "original-execution", role: "arbitrary-role-9", sourceSha: "a".repeat(40) }, invocationId: "dynamic/9", attempt: 1,
      nativeSessionId: nativeId, nativeSessionFile: sessionFile, inputVectorDigest: "b".repeat(64), outputCandidate: "c".repeat(40), contextDigest: "d".repeat(64) };
    const primary = sealPrimary(identity, entryId, primaryEntry(rows, entryId), value => value as { approval: string });
    const policy = join(home, "phase.json"), auditFile = join(home, "denial.jsonl");
    await writeFile(policy, JSON.stringify({ phase: "interview", nativeSessionId: nativeId, nativeSessionFile: sessionFile, api: "openai-completions", maxOutputTokens: 1000, auditFile }));
    mode = "interview"; execution = await run(policy); assert.equal(execution.code, 0, execution.errors + execution.output);
    const after = await readFile(sessionFile, "utf8"); assert(after.startsWith(before));
    assert.deepEqual(payloads[1].tools, payloads[0].tools);
    assert.equal(payloads[1].tool_choice, "none"); assert.equal(payloads[1].max_tokens, 1000);
    assert.deepEqual(payloads[1].messages.slice(0, payloads[0].messages.length), payloads[0].messages);
    assert.equal(primary.result.approval, "reject");
    assert.equal(primaryEntry(after.trim().split("\n"), entryId), primaryEntry(rows, entryId));
    mode = "forbidden"; await run(policy);
    assert.match(await readFile(auditFile, "utf8"), /forbidden-tool/);
    assert.equal(payloads.length, 3, "Forbidden call cannot trigger an inference retry loop");
    assert.equal(primary.result.approval, "reject");
  } finally {
    Object.keys(process.env).forEach(key => { if (!(key in previous)) delete process.env[key]; }); Object.assign(process.env, previous);
    server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok()));
    await rm(home, { recursive: true, force: true });
  }
});
