import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, appendFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { NativeCapture } from "../../../packages/workflow-runtime/src/native-capture.ts";
import { observePi } from "../../../.github/integrations/workflows/live-session.ts";
import { ExecutionEvidence } from "../../../agent-workflows/qrspi/helpers/execution-evidence.ts";
import { Development } from "../../../agent-workflows/qrspi/helpers/development.ts";
import { command } from "../../../packages/workflow-runtime/src/command.ts";
import { Sources } from "../../../agent-workflows/qrspi/helpers/source-tasks.ts";
import { localGit } from "../../../packages/workflow-runtime/src/workspace-files.ts";
import { reviewEvidenceTools } from "../../../agent-workflows/qrspi/helpers/development-review.ts";

const binding = { schemaVersion: 2 as const, workspace: "fixture", workspace_ref: "ws-fixture", process: "capture", thread: "capture" };
const session = { id: "session", parentId: null, role: "reviewer-1", executionId: "1-1", sourceSha: "a".repeat(40) };

test("Pi stdout gets separate 3MB headroom, private high-water metrics and threshold notices", async () => {
  const root = await mkdtemp(join(tmpdir(), "stdout-headroom-")), stored: any[] = [];
  const evidence = new ExecutionEvidence(binding, "1-1", async (_key, value) => { stored.push(value); });
  const stop = observePi(root, evidence, session, () => {});

  try {
    const row = { type: "agent_end", messages: ["x".repeat(2_750_000)] };

    await writeFile(join(root, "pi-events.log"), JSON.stringify(row) + "\n");
    await stop(); await stop();
    const events = stored.flatMap(v => v.events ?? []).map(e => e.data?.event);

    assert.equal(events.filter(e => e?.type === "agent_end").length, 1);
    assert.equal(events.filter(e => e?.type === "capture_metrics").length, 1, "finalization is idempotent");
    const metrics = events.find(e => e?.type === "capture_metrics");

    assert.equal(metrics.rowLimitBytes, 3_000_000);
    assert.equal(metrics.maximumRowBytes, Buffer.byteLength(JSON.stringify(row)));
    assert.equal(metrics.maximumByType.agent_end, metrics.maximumRowBytes);
    assert.equal(metrics.nearLimit.at90Percent, 1);
    assert(events.some(e => e?.type === "capture_threshold" && e.eventType === "agent_end"));
  } finally { await stop().catch(() => {}); await evidence.close(); await rm(root, { recursive: true, force: true }); }
});

test("oversized stdout retains exact bounded private parts and manifest, then fails without losing subsequent rows", async () => {
  const root = await mkdtemp(join(tmpdir(), "stdout-oversize-")), stored: any[] = [];
  const evidence = new ExecutionEvidence(binding, "1-1", async (_key, value) => { stored.push(value); });
  const stop = observePi(root, evidence, session, () => {});

  try {
    const row = Buffer.from(JSON.stringify({ type: "agent_end", messages: ["🥧".repeat(800_000)] }));

    await writeFile(join(root, "pi-events.log"), Buffer.concat([row, Buffer.from('\n{"type":"after"}\n')]));
    await assert.rejects(stop(), /oversized rows/);
    const events = stored.flatMap(v => v.events ?? []).map(e => e.data?.event);
    const manifest = events.find(e => e?.type === "oversized_row");
    const parts = events.filter(e => e?.type === "oversized_row_part");

    assert.equal(manifest.bytes, row.length); assert.equal(manifest.complete, true);
    assert.equal(manifest.source, "pi-events.log"); assert.equal(manifest.byteOffset, 0);
    assert.equal(manifest.sha256, createHash("sha256").update(row).digest("hex"));
    assert.equal(parts.length, manifest.parts);
    assert.deepEqual(Buffer.concat(parts.map(e => Buffer.from(e.data, "base64"))), row);
    assert(parts.every(e => Buffer.from(e.data, "base64").length <= 64000));
    assert(events.some(e => e?.type === "after"));
    assert(!events.some(e => e?.type === "agent_end"), "oversized payload is not reparsed as a normal event");
  } finally { await stop().catch(() => {}); await evidence.close(); await rm(root, { recursive: true, force: true }); }
});

test("unterminated oversized rows have explicit partial coverage and failed diagnostic uploads propagate", async () => {
  const root = await mkdtemp(join(tmpdir(), "stdout-partial-")), diagnostics: any[] = [];

  try {
    const file = join(root, "pi-events.log"), row = Buffer.from("x".repeat(200000));
    const capture = new NativeCapture(root, () => {}, async () => {}, /events\.log$/, {
      rowBytes: 100000, retainBytes: 120000, diagnostic: v => diagnostics.push(v),
    });

    await writeFile(file, row.subarray(0, 150000)); await capture.collect();
    await appendFile(file, row.subarray(150000)); await capture.collect();
    await assert.rejects(capture.finish(), /oversized rows/);
    const manifest = diagnostics.find(e => e.type === "oversized_row");

    assert.equal(manifest.bytes, 200000); assert.equal(manifest.retainedBytes, 120000);
    assert.equal(manifest.complete, false); assert.equal(manifest.newline, false);
    assert.equal(manifest.sha256, createHash("sha256").update(row).digest("hex"));
    const failed = new NativeCapture(root, () => {}, async () => { throw Error("private upload unavailable"); }, /events\.log$/, {
      rowBytes: 100000, diagnostic: () => {},
    });

    await assert.rejects(failed.collect(), /private upload unavailable/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("validated worker rejection survives stdout failure without becoming an accepted evaluation", async () => {
  const root = await mkdtemp(join(tmpdir(), "durable-answer-")), app = join(root, "app"), home = join(root, "host");
  const saved = new Map<string, any>();

  await mkdir(app); await mkdir(join(home, "pi"), { recursive: true }); await writeFile(join(home, "pi/models.json"), "{}");
  localGit(app, ["init", "-q"]); await writeFile(join(app, "answer"), "base"); localGit(app, ["add", "answer"]);
  localGit(app, ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "base"]);
  const base = localGit(app, ["rev-parse", "HEAD"]);
  const sources = new Sources(root, home, [{ path: "app", repository: "local/source", branch: "refs/heads/local", commit: base }], undefined as any, false, "capture");
  const evidence = new ExecutionEvidence(binding, "1-1", async () => {});
  const dev = new Development({ schemaVersion: 2, process: "capture", thread: "capture", member: "app", task: "Review", acceptanceCriteria: ["Exact candidate"] },
    sources, home, binding, "1-1", evidence, async (key, value) => { saved.set(key, structuredClone(value)); }, new AbortController().signal, base);

  try {
    dev.readResult = async key => saved.get(key);
    await dev.beginReview();
    const launch = await dev.allocate("reviewer-1");
    const result = { candidate: base, approval: "reject", summary: "Concrete defect", findings: ["Fix boundary"] };

    await (dev as any).agents.get("reviewer-1").submission.submit({ key: "primary", payload: result });
    await writeFile(join(launch.dir, "sessions/session.jsonl"), [
      { type: "session", id: "native-session" },
      { type: "message", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: `<final-response>${JSON.stringify(result)}</final-response>` }] } },
    ].map(v => JSON.stringify(v)).join("\n") + "\n");
    await writeFile(join(launch.dir, "pi-events.log"), JSON.stringify({ type: "agent_end", messages: ["x".repeat(3_100_000)] }) + "\n");
    await assert.rejects(dev.complete("reviewer-1"), /oversized rows/);
    const retained = saved.get("cycles/1/results/reviewer-1.json");

    assert.equal(retained.result.approval, "reject"); assert.equal(retained.candidate, base);
    assert.equal(retained.session.role, "reviewer-1"); assert.equal(retained.evidenceStatus, "pending");
    assert.equal(saved.has("cycles/1/evaluations/reviewer-1.json"), false);
    assert.equal(dev.state.evaluations.length, 0);
    assert.equal(saved.get("cycles/1/capture-failure/reviewer-1.json").resultRecorded, true);
    const invalid = await dev.allocate("reviewer-2");

    await assert.rejects((dev as any).agents.get("reviewer-2").submission.submit({ key: "primary", payload: { ...result, candidate: "f".repeat(40) } }), /current-candidate/);
    await writeFile(join(invalid.dir, "sessions/session.jsonl"), [
      { type: "session", id: "native-invalid" },
      { type: "message", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: `<final-response>${JSON.stringify({ ...result, candidate: "f".repeat(40) })}</final-response>` }] } },
    ].map(v => JSON.stringify(v)).join("\n") + "\n");
    await assert.rejects(dev.complete("reviewer-2"));
    assert.equal(saved.has("cycles/1/results/reviewer-2.json"), false, "Wrong-candidate answers are not retained as validated results");
    assert.equal(saved.has("cycles/1/evaluations/reviewer-2.json"), false);
    assert.equal(saved.get("progress.json").roles[0].status, "failed");
  } finally {
    await dev.closeAgents().catch(() => {}); await evidence.close();

    for (const task of sources.tasks) { localGit(app, ["worktree", "remove", "--force", sources.directory(task)]); localGit(app, ["branch", "-D", task.branch]); }

    await rm(root, { recursive: true, force: true });
  }
});

test("deep review discovers interrupted archives with exact coverage, without inventing completion", async () => {
  const name = "cycles/1/interrupted/reviewer-3.json";
  const tools = reviewEvidenceTools({}, async key => key === name ? { backend: "spec-kit", resultRecorded: true, session: { status: "failed" }, native: [] }
    : key === "cycles/1/native/reviewer-3.json" ? { backend: "spec-kit", session: { status: "completed" }, native: [] } : undefined, true);
  const value = await tools.call({ args: { area: "evidence", operation: "read", args: { name: "cycles/1/native/reviewer-3.json", view: "summary" } } });

  assert.equal((value as any).name, name);
  assert.deepEqual([...tools.coverage], [name]);
  assert(JSON.parse((value as any).text).resultRecorded);
  assert.equal(JSON.parse((value as any).text).summary.resultStatus, "failed", "Interrupted terminal state supersedes a provisional successful archive");
  const failureName = "cycles/1/capture-failure/reviewer-3.json";
  const fallback = reviewEvidenceTools({}, async key => key === failureName ? { status: "failed", error: "late capture failure" }
    : key === "cycles/1/native/reviewer-3.json" ? { backend: "spec-kit", session: { status: "completed" }, result: { status: "completed" }, native: [] } : undefined, true);
  const page = await fallback.call({ args: { area: "evidence", operation: "read", args: { name: "cycles/1/native/reviewer-3.json", view: "summary" } } });

  assert.equal(JSON.parse((page as any).text).summary.resultStatus, "failed");
  assert(fallback.coverage.has(failureName));
});

test("late session-span failure cannot retain an eligible approval or be masked by failed diagnostics", async () => {
  const root = await mkdtemp(join(tmpdir(), "late-finalization-")), app = join(root, "app"), home = join(root, "host");
  const saved = new Map<string, any>();

  await mkdir(app); await mkdir(join(home, "pi"), { recursive: true }); await writeFile(join(home, "pi/models.json"), "{}");
  localGit(app, ["init", "-q"]); await writeFile(join(app, "answer"), "base"); localGit(app, ["add", "answer"]);
  localGit(app, ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "base"]);
  const base = localGit(app, ["rev-parse", "HEAD"]);
  const sources = new Sources(root, home, [{ path: "app", repository: "local/source", branch: "refs/heads/local", commit: base }], undefined as any, false, "late");
  const evidence = new ExecutionEvidence(binding, "1-1", async () => {});
  const dev = new Development({ schemaVersion: 2, process: "late", thread: "capture", member: "app", task: "Review", acceptanceCriteria: ["Exact candidate"] },
    sources, home, binding, "1-1", evidence, async (key, value) => {
      if (key === "cycles/1/capture-failure/reviewer-1.json") throw Error("secondary diagnostic save failed");

      saved.set(key, structuredClone(value));
    }, new AbortController().signal, base);
  const primary = Error("original terminal-span upload failed");

  try {
    dev.readResult = async key => saved.get(key);
    await dev.beginReview();

    for (const role of ["reviewer-1", "reviewer-2", "tester"] as const) {
      const launch = await dev.allocate(role);
      const result = { candidate: base, approval: "approve", summary: "Candidate reviewed", findings: [] };

      await (dev as any).agents.get(role).submission.submit({ key: "primary", payload: result });
      await writeFile(join(launch.dir, "sessions/session.jsonl"), [
        { type: "session", id: "native-" + role },
        { type: "message", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: `<final-response>${JSON.stringify(result)}</final-response>` }] } },
      ].map(v => JSON.stringify(v)).join("\n") + "\n");
      const agent = (dev as any).agents.get(role);

      if (role === "reviewer-1") {
        const finish = agent.finish;

        agent.finish = async (error: unknown) => { await finish(error);

          throw primary; };

        await assert.rejects(dev.complete(role), error => error === primary);
        assert(saved.has("cycles/1/results/reviewer-1.json"));
        assert(!saved.has("cycles/1/evaluations/reviewer-1.json"));
        assert(!saved.has("cycles/1/native/reviewer-1.json"), "Terminal span failure cannot leave a successful native archive");
      } else {
        if (role === "tester") {
          const argv = [process.execPath, "-e", "process.exit(0)"];

          agent.requiredChecks = [argv]; agent.tests.push(await command(app, launch.dir, argv));
        }

        await dev.complete(role);
      }
    }

    assert.equal(saved.get("progress.json").roles.find((r: any) => r.role === "reviewer-1").status, "failed");
    await assert.rejects(dev.assess(), /must finish successfully/);
    assert.notEqual(dev.state.status, "accepted");
    assert.equal(dev.state.evaluations.length, 2);
  } finally {
    await dev.closeAgents().catch(() => {}); await evidence.close();

    for (const task of sources.tasks) { localGit(app, ["worktree", "remove", "--force", sources.directory(task)]); localGit(app, ["branch", "-D", task.branch]); }

    await rm(root, { recursive: true, force: true });
  }
});

for (const timing of ["before-complete", "concurrent"] as const) test(`shared stdout upload failure ${timing} retains unread native answer and original error through cleanup`, async () => {
  const root = await mkdtemp(join(tmpdir(), "shared-capture-failure-")), app = join(root, "app"), home = join(root, "host");
  const saved = new Map<string, any>();

  await mkdir(app); await mkdir(join(home, "pi"), { recursive: true }); await writeFile(join(home, "pi/models.json"), "{}");
  localGit(app, ["init", "-q"]); await writeFile(join(app, "answer"), "base"); localGit(app, ["add", "answer"]);
  localGit(app, ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "base"]);
  const base = localGit(app, ["rev-parse", "HEAD"]);
  const sources = new Sources(root, home, [{ path: "app", repository: "local/source", branch: "refs/heads/local", commit: base }], undefined as any, false, "shared");
  let rejectUpload = false;
  const primary = Error("original shared stdout upload failed");
  const evidence = new ExecutionEvidence(binding, "1-1", async () => { if (rejectUpload) throw primary; });
  const dev = new Development({ schemaVersion: 2, process: "shared", thread: "capture", member: "app", task: "Review", acceptanceCriteria: ["Exact candidate"] },
    sources, home, binding, "1-1", evidence, async (key, value) => { saved.set(key, structuredClone(value)); }, new AbortController().signal, base);

  try {
    dev.readResult = async key => saved.get(key);
    await dev.beginReview();
    const launch = await dev.allocate("reviewer-1");
    const result = { candidate: base, approval: "approve", summary: "Reviewed candidate", findings: [] };

    await (dev as any).agents.get("reviewer-1").submission.submit({ key: "primary", payload: result });
    await writeFile(join(launch.dir, "sessions/session.jsonl"), [
      { type: "session", id: "native-shared" },
      { type: "message", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: `<final-response>${JSON.stringify(result)}</final-response>` }] } },
    ].map(v => JSON.stringify(v)).join("\n") + "\n");
    await writeFile(join(launch.dir, "pi-events.log"), JSON.stringify({ type: "agent_end" }) + "\n");
    rejectUpload = true;

    if (timing === "before-complete") {
      evidence.event("pi", {}, { source: "pi-events.log", event: { type: "prior_stdout" } });
      await assert.rejects(evidence.flush(), error => error === primary);
    }

    await assert.rejects(dev.complete("reviewer-1"), error => error === primary);
    const retained = saved.get("cycles/1/results/reviewer-1.json");

    assert.equal(retained.result.approval, "approve"); assert.equal(retained.candidate, base);
    assert.equal(retained.session.executionId, "1-1"); assert.equal(retained.role, "reviewer-1");
    assert(!saved.has("cycles/1/evaluations/reviewer-1.json")); assert.equal(dev.state.evaluations.length, 0);
    await assert.rejects(dev.assess()); assert.notEqual(dev.state.status, "accepted");
    await assert.rejects(dev.closeAgents(), error => error === primary);
    assert.equal(saved.get("cycles/1/interrupted/reviewer-1.json").resultRecorded, true);
    assert.equal(saved.get("progress.json").roles[0].status, "failed");
  } finally {
    await dev.closeAgents().catch(() => {}); await evidence.close().catch(() => {});

    for (const task of sources.tasks) { localGit(app, ["worktree", "remove", "--force", sources.directory(task)]); localGit(app, ["branch", "-D", task.branch]); }

    await rm(root, { recursive: true, force: true });
  }
});
