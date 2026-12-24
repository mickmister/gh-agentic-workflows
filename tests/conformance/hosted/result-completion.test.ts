import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Development } from "../../../agent-workflows/qrspi/helpers/development.ts";
import { Sources } from "../../../agent-workflows/qrspi/helpers/source-tasks.ts";
import { ExecutionEvidence } from "../../../agent-workflows/qrspi/helpers/execution-evidence.ts";
import { localGit } from "../../../packages/workflow-runtime/src/workspace-files.ts";

for (const mode of ["duplicate", "cancel-during-reservation", "abnormal-stop"] as const) {
  test(`result completion admission: ${mode}`, async () => {
    const root = await mkdtemp(join(tmpdir(), "completion-admission-")), app = join(root, "app"), home = join(root, "home");
    const saved = new Map<string, any>(), controller = new AbortController();

    await mkdir(app); await mkdir(join(home, "pi"), { recursive: true }); await writeFile(join(home, "pi/models.json"), "{}");
    localGit(app, ["init", "-q"]); await writeFile(join(app, "answer"), "base"); localGit(app, ["add", "."]);
    localGit(app, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "base"]);
    const base = localGit(app, ["rev-parse", "HEAD"]), binding = { schemaVersion: 2 as const, workspace: "fixture", workspace_ref: "fixture", thread: "results", process: mode };
    const sources = new Sources(root, home, [{ path: "app", repository: "local/app", branch: "refs/heads/local", commit: base }], undefined as any, false, mode);
    const evidence = new ExecutionEvidence(binding, "1-1", async () => {});
    const dev = new Development({ schemaVersion: 2, process: mode, thread: "results", member: "app", task: "Review", acceptanceCriteria: ["Exact candidate"] },
      sources, home, binding, "1-1", evidence, async (key, value) => {
        saved.set(key, structuredClone(value));

        if (key.includes("result-pending/") && mode === "cancel-during-reservation") controller.abort(Error("cancelled during reservation"));
      }, controller.signal, base);

    dev.readResult = async key => saved.get(key);

    try {
      await dev.beginReview(); const launch = await dev.allocate("reviewer-1");

      await writeFile(join(launch.dir, "sessions/session.jsonl"), [
        { type: "session", id: "original-native-session" },
        { type: "message", message: { role: "assistant", stopReason: mode === "abnormal-stop" ? "error" : "stop", content: [{ type: "text", text: "No submitted result" }] } },
      ].map(row => JSON.stringify(row)).join("\n") + "\n");

      if (mode === "duplicate") {
        const outcomes = await Promise.allSettled([dev.prepareCompletion("reviewer-1"), dev.prepareCompletion("reviewer-1")]);

        assert.equal(outcomes.filter(value => value.status === "fulfilled").length, 1);
        assert.equal(outcomes.filter(value => value.status === "rejected").length, 1);
        assert.equal(saved.get("cycles/1/result-pending/reviewer-1.json").completionAttempts, 1);
        assert(dev.hasPendingResults);
      } else {
        await assert.rejects(dev.prepareCompletion("reviewer-1"), mode === "abnormal-stop" ? /did not finish normally/ : /cancelled during reservation/);
        assert.equal(saved.has("cycles/1/result-pending/reviewer-1.json"), mode !== "abnormal-stop");
      }

      assert.equal(saved.has("cycles/1/submissions/reviewer-1.json"), false);
      assert.equal(dev.state.evaluations.length, 0);
    } finally { await dev.closeAgents().catch(() => {}); await evidence.close(); await rm(root, { recursive: true, force: true }); }
  });
}
