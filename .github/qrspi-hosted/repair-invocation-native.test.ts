import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { AdmissionAuthority, digest, type ConditionalRecords, type Versioned } from "../../packages/workflow-tools/src/admission.ts";
import { RecoveryAuthority } from "../../packages/workflow-tools/src/recovery.ts";
import { prepareRepair, withRepairInvocation } from "./development-invocation.ts";
import { materializeCandidate } from "./candidate-retention.ts";
import { runDevelopment } from "./development-run.ts";
import { Sources } from "./source.ts";
import { localGit } from "./workspace.ts";
import { ExecutionEvidence } from "./execution.ts";

test("pinned Spec Kit/Pi gives fresh authorized repair exact retained work and failure, without altering original seal", { timeout: 180000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "repair-native-")), previous = { ...process.env };
  t.after(async () => { process.env = previous; await rm(root, { recursive: true, force: true }); });
  const repo = join(root, "source", "app"); await mkdir(repo, { recursive: true });
  localGit(repo, ["init", "-qb", "main"]); await writeFile(join(repo, "answer"), "base"); localGit(repo, ["add", "."]);
  localGit(repo, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "base"]);
  const base = localGit(repo, ["rev-parse", "HEAD"]);
  const rows = new Map<string, Versioned>(); let version = 0;
  const records: ConditionalRecords = {
    async read(key) { return structuredClone(rows.get(key) ?? null); },
    async replace(key, expected, value) {
      if ((rows.get(key)?.version ?? null) !== expected) return null;
      const row = { value: structuredClone(value), version: String(++version) }; rows.set(key, row); return structuredClone(row);
    },
  };
  const authority = new AdmissionAuthority(records), recovery = new RecoveryAuthority(authority, {
    async readCheckpoint() { return null; }, async writeCheckpoint() { throw Error("Fresh invocation is not native resume"); },
  }, () => 1000);
  const pin = { repository: "owner/app", commit: base, path: "development.yml" };
  let original = (await authority.admit("github:1", { id: "pending", workspace: "fixture", state: "running", resolved: {
    intent: { workspace: "fixture", key: "original", workflow: "development", input: {} }, runtime: pin, definition: pin,
    sources: [{ repo: "app", repository: "owner/app", commit: base }],
    policies: { standaloneResult: "receipt", onboardingStorage: "configured-store", workflowPublication: "explicit" },
  } })).current;
  original = await authority.update(original, { phase: "acknowledged" });
  const contextObject = { execution: original.value.receipt.id, workspace: "fixture", task: "Implement preserved answer" };
  const environmentObject = { execution: original.value.receipt.id, node: process.version, specKitCommit: "980b3d027f4bd7958c35f97f618d854b41320e3f" };
  const owner = randomUUID();
  original = await recovery.begin(original, { owner, occurrence: "freeze/publication", contextDigest: digest(contextObject), environmentDigest: digest(environmentObject), deadline: 10000 });
  const originalId = original.value.receipt.id;
  const saved = new Map<string, any>(), repaired = new Map<string, any>(), rounds = new Map<string, number>();
  let phase = "original", failure: unknown, pushes = 0;
  const environment = { summary: "Fixture toolchain", declarationPaths: [], limitations: [], maintenance: { disposition: "unchanged", reason: "Uses pinned host tools" } };
  const server = createServer((req, res) => { void (async () => {
    let body = ""; for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body), text = payload.messages.map((message: any) => typeof message.content === "string" ? message.content : Array.isArray(message.content) ? message.content.map((part: any) => part.text ?? "").join("\n") : "").join("\n");
    const role = text.match(/Assigned role: (implementer|reviewer-[12]|tester)/)?.[1]; assert(role);
    const key = `${phase}/${role}`, round = rounds.get(key) ?? 0; rounds.set(key, round + 1);
    let tool: { name: string; args: any } | undefined;
    if (role === "implementer") {
      if (phase === "repair") {
        assert(text.includes("synthetic rejection: workflow file requires agent inspection"), "Fresh agent receives concrete failure");
        assert(text.includes("candidate-bundle.json") && text.includes(originalId), "Fresh agent receives retained provenance");
      }
      if (round === 0) tool = { name: "workspace_operation", args: { area: "files", operation: "read", args: { path: "answer" } } };
      else if (round === 1) {
        assert(text.includes(phase === "original" ? "base" : "preserved implementation"));
        tool = { name: "workspace_operation", args: { area: "files", operation: "write", args: { path: "answer", content: phase === "original" ? "preserved implementation" : "authorized repaired implementation" } } };
      } else if (round === 2) tool = { name: "agent_result_submit", args: { key: "primary", payload: { summary: phase, paths: ["answer"], environment } } };
      else assert.equal(round, 3);
    } else if (round === 0) tool = { name: "workspace_operation", args: { area: "files", operation: "read", args: { path: "answer" } } };
    else if (round === 1) {
      assert(text.includes("authorized repaired implementation"));
      const candidate = text.match(/"candidate":"([a-f0-9]{40})"/)?.[1]; assert(candidate);
      tool = { name: "agent_result_submit", args: { key: "primary", payload: { candidate, approval: "approve", summary: `${role} inspected repaired candidate`, findings: [] } } };
    } else assert.equal(round, 2);
    const delta = tool ? { role: "assistant", content: "", tool_calls: [{ index: 0, id: `${phase}-${role}-${round}`, type: "function", function: { name: tool.name, arguments: JSON.stringify(tool.args) } }] } : { role: "assistant", content: "Finished" };
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(`data: ${JSON.stringify({ id: "fixture", choices: [{ index: 0, delta, finish_reason: tool ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`);
  })().catch(error => { failure ??= error; res.writeHead(500).end("Fixture assertion failed"); }); });
  await new Promise<void>(ok => server.listen(0, "127.0.0.1", ok));
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok())); });
  Object.assign(process.env, { INFERENCE_BASE_URL: `http://127.0.0.1:${(server.address() as any).port}/v1`, INFERENCE_API_KEY: "fixture", QRSPI_MODEL: "test-model", WORKFLOW_MODEL: "test-model" });
  const members = [{ path: "app", repository: "owner/app", branch: "refs/heads/main", commit: base }];
  const home = join(root, "first"), sources = new Sources(join(root, "source"), home, members, { git: async () => { pushes++; throw Error("synthetic rejection: workflow file requires agent inspection"); } } as any, true, "original");
  const binding = { workspace: "fixture", workspace_ref: "fixture", process: "original", bead: "fixture" };
  const evidence = new ExecutionEvidence(binding, originalId, async () => {}); t.after(() => evidence.close());
  await assert.rejects(runDevelopment(home, { schemaVersion: 1, process: "original", bead: "fixture", member: "app", baseCommit: base, task: "Implement preserved answer", acceptanceCriteria: ["preserve candidate"], testCommands: [[process.execPath, "-e", "process.exit(0)"]], publishCandidate: true }, sources, binding, originalId, evidence,
    async (key, value) => { saved.set(key, structuredClone(value)); }, undefined, { read: async key => saved.get(key), timeoutMs: 120000 }));
  if (failure) throw failure;
  assert.equal(pushes, 1); assert(!rounds.has("original/reviewer-1"));
  const oldSeal = structuredClone(saved.get("cycles/1/submissions/implementer.json")); assert(oldSeal);
  const closure = saved.get("cycles/1/candidate-bundle.json"); assert(closure);
  const input = { originalExecution: originalId, failedOccurrence: "freeze/publication", repairKey: "repair", actor: "github:1", workspace: "fixture", retained: {
    candidate: "cycles/1/candidate-bundle.json", source: "source-vector.json", context: "identity.json", environment: "environment.json", result: "cycles/1/submissions/implementer.json", failure: "git-diagnostics/rejected.json",
  } };
  saved.set(input.retained.context, contextObject);
  saved.set(input.retained.environment, environmentObject);
  saved.set(input.retained.source, { execution: originalId, members });
  saved.set(input.retained.failure, { execution: originalId, occurrence: input.failedOccurrence,
    status: 1, stderr: "synthetic rejection: workflow file requires agent inspection", effectState: "reconciled" });
  const expected = Object.fromEntries(Object.values(input.retained).map(key => [key, digest(saved.get(key))]));
  const repairContext = { authority, recovery, actor: "github:1", workspace: "fixture", owner, fence: 1, signal: new AbortController().signal,
    inspect: async (request: typeof input) => {
      for (const key of Object.values(request.retained)) {
        assert(saved.has(key), `Missing retained object: ${key}`);
        assert.equal(digest(saved.get(key)), expected[key], `Tampered retained object: ${key}`);
      }
      const identity = saved.get(request.retained.context), env = saved.get(request.retained.environment),
        source = saved.get(request.retained.source), diagnostic = saved.get(request.retained.failure), candidate = saved.get(request.retained.candidate);
      for (const object of [identity, env, source, diagnostic]) assert.equal(object.execution, request.originalExecution);
      assert.equal(candidate.executionId, request.originalExecution);
      assert.deepEqual(candidate.sourceVector, source.members);
      assert.equal(diagnostic.occurrence, request.failedOccurrence);
      assert.deepEqual(saved.get(request.retained.result), oldSeal);
      return { retained: request.retained, contextDigest: digest(identity), environmentDigest: digest(env), sourceVectorDigest: digest(source),
        candidateDigest: digest(candidate), effectState: diagnostic.effectState as "reconciled", stopped: true, repairAllowed: true,
        capabilities: ["files.read", "files.write", "execute.run", "result.submit"] };
    } };
  const diagnostic = saved.get(input.retained.failure);
  saved.delete(input.retained.failure);
  await assert.rejects(prepareRepair(input, repairContext), /Missing retained object/);
  saved.set(input.retained.failure, { ...diagnostic, stderr: "tampered" });
  await assert.rejects(prepareRepair(input, repairContext), /Tampered retained object/);
  saved.set(input.retained.failure, diagnostic);
  const authorization = await prepareRepair(input, repairContext);
  const restoreRoot = join(root, "restore"), app = join(restoreRoot, "app"); await mkdir(app, { recursive: true }); localGit(app, ["init", "-q"]);
  await materializeCandidate(closure, app, root); assert.equal(localGit(app, ["rev-parse", "HEAD"]), closure.candidate);
  phase = "repair";
  const repairHome = join(root, "second"), repairSources = new Sources(restoreRoot, repairHome, [{ ...members[0], commit: closure.candidate }], {} as any, true, "repair");
  const repairBinding = { ...binding, process: "repair" }, repairEvidence = new ExecutionEvidence(repairBinding, authorization.invocationId, async () => {}); t.after(() => repairEvidence.close());
  const state = await withRepairInvocation(authorization, repairContext, () => runDevelopment(repairHome, { schemaVersion: 1, process: "repair", bead: "fixture", member: "app", baseCommit: closure.candidate,
    task: `Authorized repair. Failure: ${saved.get(authorization.retained.failure).stderr}. Context: ${JSON.stringify(saved.get(authorization.retained.context))}. Environment: ${JSON.stringify(saved.get(authorization.retained.environment))}. Provenance: ${JSON.stringify(authorization)}`,
    acceptanceCriteria: ["new candidate needs fresh independent review/test"], testCommands: [[process.execPath, "-e", "if(require('node:fs').readFileSync('answer','utf8')!=='authorized repaired implementation')process.exit(1)"]], publishCandidate: false },
    repairSources, repairBinding, authorization.invocationId, repairEvidence, async (key, value) => { repaired.set(key, structuredClone(value)); }, undefined, { read: async key => repaired.get(key), timeoutMs: 120000 }));
  if (failure) throw failure;
  assert.equal(state.status, "accepted"); assert.equal(state.evaluations.length, 3); assert.notEqual(state.candidate, closure.candidate);
  assert.deepEqual(saved.get("cycles/1/submissions/implementer.json"), oldSeal);
  assert(repaired.get("cycles/1/submissions/implementer.json")); assert.equal(pushes, 1);
  // The runtime created a fresh native session and sealed result, never reopening
  // the old one. Verify both receipts remain different immutable observations.
  assert.notDeepEqual(repaired.get("cycles/1/submissions/implementer.json"), oldSeal);
});
