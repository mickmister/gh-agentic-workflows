import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { nativeFiles } from "../../../packages/workflow-runtime/src/pi.ts";
import { limits } from "../../../packages/workflow-runtime/src/bounds.ts";

test("already-streamed Pi stdout is not duplicated; native session and other log bounds remain enforced", async () => {
  const home = await mkdtemp(join(tmpdir(), "pi-archive-"));

  try {
    await mkdir(join(home, "sessions"));
    await writeFile(join(home, "sessions/session.jsonl"), '{"type":"session"}\n');
    await writeFile(join(home, "pi-stderr.log"), "diagnostic\n");
    await writeFile(join(home, "pi-events.log"), "x".repeat(limits.file + 1));
    await assert.rejects(nativeFiles(home), /native evidence/);
    const retained = await nativeFiles(home, false, { piEventsStreamed: true });

    assert.equal(retained[join(home, "sessions/session.jsonl")], '{"type":"session"}\n');
    assert.equal(retained[join(home, "pi-stderr.log")], "diagnostic\n");
    assert.equal(join(home, "pi-events.log") in retained, false);
    await writeFile(join(home, "sessions/session.jsonl"), "x".repeat(limits.file + 1));
    await assert.rejects(nativeFiles(home, false, { piEventsStreamed: true }), /native evidence/);
  } finally { await rm(home, { recursive: true, force: true }); }
});
