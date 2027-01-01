import { test } from "node:test";
import assert from "node:assert/strict";
import { initialReviewEvidence, reviewEvidenceTools } from "./development-review.ts";

test("review author cannot execute, write, delegate or escape its assigned evidence; fast review excludes full OTLP", async () => {
  const reads: string[] = [], tools = reviewEvidenceTools({ candidate: "exact" }, async name => { reads.push(name);

    return { content: "e".repeat(20000) }; }, false);

  assert.deepEqual(await tools.call({ args: { area: "assignment" } }), { candidate: "exact" });
  for (const args of [{ area: "execute", operation: "run" }, { area: "files", operation: "write" }, { area: "workspace_workers" },
    { area: "evidence", operation: "read", args: { name: "../other/identity.json" } }, { area: "evidence", operation: "read", args: { name: "evidence/spans/0123456789abcdef.json" } }])
    await assert.rejects(tools.call({ args }));
  const first: any = await tools.call({ args: { area: "evidence", operation: "read", args: { name: "cycles/1/native/implementer.json" } } });

  assert.equal(first.text.length, 16000); assert.equal(first.nextOffset, 16000);
  const second: any = await tools.call({ args: { area: "evidence", operation: "read", args: { name: "cycles/1/native/implementer.json", offset: first.nextOffset } } });

  assert.equal(second.nextOffset, null); assert.equal(reads.length, 2);
  assert.deepEqual([...tools.coverage], ["cycles/1/native/implementer.json"]);
});

test("deferred evidence reader has bounded native/chunk/span reads and explicitly reports absent data", async () => {
  const tools = reviewEvidenceTools({}, async name => name.endsWith("000001.json") ? { events: [{ kind: "failed" }] } : undefined, true);
  const present: any = await tools.call({ args: { area: "evidence", operation: "read", args: { name: "evidence/chunks/000001.json" } } });

  assert.equal(present.available, true);
  assert.deepEqual(await tools.call({ args: { area: "evidence", operation: "read", args: { name: "evidence/spans/0123456789abcdef.json" } } }), { name: "evidence/spans/0123456789abcdef.json", available: false });
  await assert.rejects(tools.call({ args: { area: "evidence", operation: "read", args: { name: "cycles/19/native/implementer.json" } } }));
});

test("integration evidence after cycle four and scoped receipts remain readable without escaping the execution", async () => {
  const candidate = "b".repeat(40), receipt = `delivery/effects/${candidate}/r2/branch/receipt.json`;
  const records: Record<string, any> = {
    "cycles/5/verification-outcomes.json": { candidate, commands: [["npm", "test"]], results: [{ commandId: "check", exitCode: 0, outcome: "completed", stdout: "private logs not embedded" }] },
    "cycles/12/native/implementer.json": { session: { status: "completed" }, native: [] },
    "cycles/18/native/implementer.json": { session: { status: "completed" }, native: [] },
    [receipt]: { status: "verified", observation: { commit: candidate } },
    "finalization-failure.json": { status: "uncertain", retainedDelivery: { status: "delivered", candidate } },
  };
  const embedded = await initialReviewEvidence(async name => records[name], 5);

  assert.equal((embedded["cycles/5/verification-outcomes.json"] as any).results[0].outcome, "completed");
  assert(!JSON.stringify(embedded).includes("private logs not embedded"));
  const tools = reviewEvidenceTools({}, async name => records[name], true);

  for (const name of ["cycles/12/native/implementer.json", "cycles/18/native/implementer.json", receipt, "finalization-failure.json"]) {
    const page: any = await tools.call({ args: { area: "evidence", operation: "read", args: { name } } });

    assert.equal(page.available, true);
  }

  await initialReviewEvidence(async () => undefined, 18);
  await assert.rejects(initialReviewEvidence(async () => undefined, 19));
  await assert.rejects(tools.call({ args: { area: "evidence", operation: "read", args: { name: receipt.replace("/r2/", "/r3/") } } }));
});

test("large Unicode assignments stay readable in bounded windows instead of failing the tool-result limit", async () => {
  const assignment = { task: "界".repeat(60000) }, tools = reviewEvidenceTools(assignment, async () => undefined, true);
  let offset = 0, text = "";

  for (;;) {
    const page: any = await tools.call({ args: { area: "assignment", args: offset ? { offset } : {} } });

    assert(Buffer.byteLength(JSON.stringify(page)) < 256000); text += page.text;

    if (page.nextOffset === null) break;

    offset = page.nextOffset;
  }

  assert.deepEqual(JSON.parse(text), assignment);
});

test("initial assignment delivers real compact evidence and counts only material actually returned", async () => {
  const records: Record<string, unknown> = {
    "source-vector.json": { members: [{ repository: "owner/repo", commit: "a".repeat(40) }], request: { task: "not duplicated" } },
    "cycles/3/verification.json": { candidate: "b".repeat(40), commands: [["npm", "test"]] },
    "cycles/3/environment.json": { candidate: "b".repeat(40), report: { summary: "Git setup" }, qualification: "observations", commandIds: ["not duplicated"] },
  };
  const embedded = await initialReviewEvidence(async name => records[name], 3);

  assert.deepEqual(embedded["source-vector.json"], { members: [{ repository: "owner/repo", commit: "a".repeat(40) }] });
  const tools = reviewEvidenceTools({ candidate: "b".repeat(40) }, async () => undefined, false, embedded);

  assert.equal(tools.coverage.size, 0);
  const response: any = await tools.call({ args: { area: "assignment" } });

  assert.deepEqual(response.embeddedEvidence, embedded);
  assert.deepEqual([...tools.coverage].sort(), Object.keys(records).sort());
  const missing = reviewEvidenceTools({}, async () => undefined, false, await initialReviewEvidence(async () => undefined, 1));

  await missing.call({ args: { area: "assignment" } });
  assert.equal(missing.coverage.size, 0, "missing evidence is never invented");
});

test("partial assignment windows do not claim inspection of embedded evidence", async () => {
  const embedded = { "source-vector.json": { members: ["界".repeat(60000)] } };
  const tools = reviewEvidenceTools({}, async () => undefined, false, embedded);
  const first: any = await tools.call({ args: { area: "assignment" } });

  assert.equal(tools.coverage.size, 0);
  await tools.call({ args: { area: "assignment", args: { offset: 60000 } } });
  assert.equal(tools.coverage.size, 0, "skipping pages is not complete coverage");
  let offset = first.nextOffset;

  while (offset !== null) {
    const page: any = await tools.call({ args: { area: "assignment", args: { offset } } });

    offset = page.nextOffset;
  }

  assert(tools.coverage.has("source-vector.json"));
});

test("native summaries expose bounded observed samples without duplicated archive files", async () => {
  const archive = { backend: "spec-kit", native: [JSON.stringify({ type: "session", id: "native" }),
    JSON.stringify({ type: "message", timestamp: "now", message: { role: "toolResult", isError: true, toolName: "workspace_operation", content: [{ type: "text", text: "x".repeat(50000) }] } })],
    files: { "pi-events.log": "never repeated" } };
  const tools = reviewEvidenceTools({}, async () => archive, true);
  const page: any = await tools.call({ args: { area: "evidence", operation: "read", args: { name: "cycles/1/native/tester.json", view: "summary" } } });
  const value = JSON.parse(page.text);

  assert.equal(value.sampled, true); assert.equal(value.sample[0].isError, true);
  assert(value.sample[0].contentPreview.length <= 2000);
  assert(!page.text.includes("never repeated"));
  await assert.rejects(tools.call({ args: { area: "evidence", operation: "read", args: { name: "cycles/1/native/tester.json", view: "invented" } } }), /Unknown evidence view/);
});
