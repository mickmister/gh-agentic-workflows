import {test} from "node:test";
import assert from "node:assert/strict";
import {retainDevelopmentOutcome, readDevelopmentOutcome, retainDevelopmentInvocationFailure} from "./development-invocation.ts";
import {evaluation, type DevelopmentProgress} from "./development.ts";
import {AgentResult} from "../../../packages/workflow-tools/src/agent-result.ts";
import {updateRunIndex} from "./run-index.ts";
import {initialReviewEvidence, reviewEvidenceTools} from "./development-review.ts";

const binding = {schemaVersion: 2 as const, workspace: "fixture", workspace_ref: "fixture", thread: "outcomes", process: "outcome"};

function fixture() {
  const state: DevelopmentProgress = {schemaVersion: 1, methodology: "review-test", binding, executionId: "1-1", status: "exhausted", cycle: 1, maxCycles: 1,
    currentStep: "done", nextStep: "report", candidate: "a".repeat(40), evaluations: [], history: []};
  const delivery = {status: "blocked" as const, reason: "review-only-no-source-delivery", candidate: state.candidate, receipts: []};
  const contract = {executionId: state.executionId, status: state.status, candidate: state.candidate, delivery};
  const objects = new Map<string, any>();
  const read = async (key: string) => objects.get(key);

  const save = async (key: string, value: unknown) => { objects.set(key, structuredClone(value)); };

  return {state, delivery, contract, objects, read, save};
}

test("missing or changed primary readback prevents the reporting boundary", async () => {
  for (const fault of ["write", "missing", "corrupt"] as const) {
    const f = fixture(); let reports = 0;

    await assert.rejects(async () => {
      await retainDevelopmentOutcome(f.state, f.delivery, f.contract, async key => fault === "missing" ? undefined : fault === "corrupt" ? {...await f.read(key), executionId: "2-1"} : f.read(key),
        async (key, value) => { if (fault === "write") throw Error("Storage unavailable");

          return f.save(key, value); });
      reports++;
    });
    assert.equal(reports, 0);
  }
});

test("foreign primary outcome cannot override current progress; legacy runs remain uncertain", async () => {
  const f = fixture();

  await f.save("progress.json", f.state);
  assert.equal(await readDevelopmentOutcome(binding, "1-1", f.read), undefined);
  await retainDevelopmentOutcome(f.state, f.delivery, f.contract, f.read, f.save);
  f.objects.get("primary-outcome.json").binding = {...binding, process: "foreign"};
  await assert.rejects(readDevelopmentOutcome(binding, "1-1", f.read), /identity or content mismatch/);
  await retainDevelopmentInvocationFailure(binding, "1-1", f.read, f.save);
  assert.equal(f.objects.get("progress.json").status, "uncertain");
  assert.equal(f.objects.get("invocation-finalization-failure.json").primaryOutcome, undefined);
});

test("malformed findings receive a field error without sealing or changing the rejection", async () => {
  let record: unknown;
  const candidate = "a".repeat(40), payload = {candidate, approval: "reject", summary: "Source defect", findings: [{path: "broken.ts", message: "Failure"}]};
  const result = new AgentResult({invocation: "1-1", session: "tester", occurrence: "c1-tester", contextDigest: "context", schemaDigest: "evaluation"},
    {read: async () => record, write: async value => { record = value; }}, value => evaluation(value, "tester", "tester", candidate), new AbortController().signal);

  await assert.rejects(result.submit({key: "primary", payload}), /findings\[0\]: expected string/);
  assert.equal(result.effectsDenied, false); assert.equal(record, undefined);
  await result.submit({key: "primary", payload: {...payload, findings: ["broken.ts: Failure"]}});
  assert.equal((record as any).payload.approval, "reject"); assert.equal(result.effectsDenied, true);
  await assert.rejects(result.submit({key: "primary", payload: {...payload, approval: "approve", findings: []}}), /already sealed/);
});

test("discovery and report evidence keep the verdict separate from finalization failures", async () => {
  const f = fixture();

  await retainDevelopmentOutcome(f.state, f.delivery, f.contract, f.read, f.save);
  const store = {read: async (key: string) => ({value: f.objects.get(key)}), put: async (key: string, value: unknown) => f.save(key, value)};

  await f.save("index", {});
  await updateRunIndex(store as any, "index", "primary-outcome.json", f.objects.get("primary-outcome.json"));
  await updateRunIndex(store as any, "index", "invocation-finalization-failure.json", {status: "failed", stage: "operation", reporting: "incomplete"});
  assert.equal(f.objects.get("index").result.status, "exhausted");
  assert.equal(f.objects.get("index").finalization.reporting, "incomplete");
  const embedded = await initialReviewEvidence(f.read, 1);

  assert.equal((embedded["primary-outcome.json"] as any).resultContract.status, "exhausted");
  const tools = reviewEvidenceTools({}, f.read, true);
  const page: any = await tools.call({args: {area: "evidence", operation: "read", args: {name: "primary-outcome.json"}}});

  assert.equal(JSON.parse(page.text).state.status, "exhausted");
});

test("production finalization saves cannot race and erase one another's inventory fields", async () => {
  const f = fixture();

  await f.save("progress.json", f.state);
  await retainDevelopmentOutcome(f.state, f.delivery, f.contract, f.read, f.save);
  await f.save("index", {result: {status: "exhausted"}});
  const store = {read: async (key: string) => {
    // Capture before yielding, reproducing the independent index read snapshots
    // used by concurrent finalization/progress saves in the previous boundary.
    const value = structuredClone(f.objects.get(key));

    await new Promise(resolve => setTimeout(resolve, 5));

    return {value};
  }, put: async (key: string, value: unknown) => f.save(key, value)};

  await retainDevelopmentInvocationFailure(binding, "1-1", f.read, async (key, value) => {
    await f.save(key, value);
    await updateRunIndex(store as any, "index", key, value);
  });
  const index = f.objects.get("index");

  assert.equal(index.result.status, "exhausted");
  assert.equal(index.finalization.reporting, "incomplete");
  assert.equal(index.progress.currentStep, "reporting-finalization-failed");
});
