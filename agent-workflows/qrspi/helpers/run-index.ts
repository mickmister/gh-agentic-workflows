import { assert } from "../../../packages/workflow-runtime/src/validation.ts";
import { digest, type PrivateStore } from "../../../packages/workflow-runtime/src/storage.ts";

/** Discovery projection only. Identity/progress/results remain the authority. */
export async function indexDevelopment(store: PrivateStore, identity: any, repository: string, createdAt: string) {
  const { binding, executionId, engineSha } = identity;

  assert(/^ws-[a-f0-9]{32}$/.test(binding?.workspace_ref) && /^\d+-\d+$/.test(executionId) && /^[\w.-]+\/[\w.-]+$/.test(repository), "Invalid run index identity");
  assert(Number.isFinite(Date.parse(createdAt)), "Invalid run index timestamp");
  const key = `run-index/${binding.workspace_ref}/${executionId}.json`;
  const value = { schemaVersion: 1, binding, executionId, repository, engineSha, createdAt, reference: `development/${digest(binding)}`,
    task: typeof identity.request?.task === "string" ? identity.request.task.slice(0, 500) : undefined };
  const prior = await store.read(key);

  if (prior) { assert((prior.value as any).reference === value.reference && (prior.value as any).executionId === executionId, "Run index identity changed");

    return key; }

  await store.put(key, value, { create: true });

  return key;
}

export async function updateRunIndex(store: PrivateStore, key: string, suffix: string, value: any) {
  if (!(suffix === "progress.json" || suffix === "primary-outcome.json" || suffix === "invocation-finalization-failure.json" || suffix === "result.json" || suffix === "analysis/result.json" || suffix === "analysis/status.json" || /cycles\/\d+\/changes\.json$/.test(suffix))) return;

  const prior = await store.read(key);

  assert(prior, "Run index admission missing");
  const next: any = { ...prior.value as object, observedAt: new Date().toISOString() };

  if (suffix === "progress.json") next.progress = { status: value.status, cycle: value.cycle, currentStep: value.currentStep, nextStep: value.nextStep, candidate: value.candidate };
  else if (suffix === "invocation-finalization-failure.json") next.finalization = { status: value.status, stage: value.stage, reporting: value.reporting, evidence: value.evidence };
  else if (suffix.endsWith("changes.json")) next.changes = { reference: suffix, repository: value.repository, base: value.base, candidate: value.candidate, fileCount: value.fileCount, additions: value.additions, deletions: value.deletions, commitCount: value.commitCount ?? value.commits.length, commitsPartial: value.commitsPartial };
  else if (suffix === "analysis/status.json") next.result = { ...next.result, analysis: value.state };
  else { const contract = value.resultContract ?? value; const d = contract.delivery;

    next.result = { status: contract.status, delivery: d && { status: d.status, kind: d.kind, repository: d.repository, candidate: d.candidate, baseCommit: d.baseCommit, url: d.url }, analysis: contract.analysis, reviewRequestId: contract.reviewRequestId, reviewUrl: value.reportUrl ?? value.review?.link };

    if (suffix === "primary-outcome.json") next.primaryOutcome = { reference: suffix, status: contract.status, candidate: contract.candidate }; }

  await store.put(key, next);
}
