import { authorizeOperation } from '../../../.github/integrations/workflows/authorize.ts';
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { assert } from "../../../packages/workflow-runtime/src/validation.ts";
import { developmentRequest, type DevelopmentProgress } from "./development.ts";
import { developmentContext, developmentBinding, developmentThread } from "./development-context.ts";
import { PrivateStore, digest } from "../../../packages/workflow-runtime/src/storage.ts";
import { Documents, protocol, publish } from "./documents.ts";
import { ExecutionEvidence } from "./execution-evidence.ts";
import { inspectDevelopment } from "./development-inspect.ts";
import { authorDevelopmentReview, developmentReviewRequest } from "./development-review.ts";
import { developmentStatus } from "./development-status.ts";
import { saveTerminalEvidence } from "../../../packages/workflow-runtime/src/terminal-evidence.ts";
import { updateRunIndex } from "./run-index.ts";
import { executionTimeoutMs } from "./execution-policy.ts";
import { privateCommandDiagnostic } from "../../../packages/workflow-runtime/src/publication-command.ts";
import { readDevelopmentOutcome } from "./development-invocation.ts";

export async function main() {
  const env = process.env;
  const publicationDeadline = Date.now() + executionTimeoutMs();

  await authorizeOperation(env);
  const request = developmentRequest(JSON.parse(env.DEVELOPMENT_REQUEST!)), supplied = JSON.parse(env.NUGS_WORKSPACE_SEED!);
  const configuredSeed = developmentContext(request.schemaVersion === 2 && env.DEVELOPMENT_DEFAULT_CONTEXT === "true"
    ? { schema_version: 2, workspace: supplied.workspace, workspace_ref: supplied.workspace_ref, engagement: supplied.engagement } : supplied, request.schemaVersion);
  const key = env.DEVELOPMENT_REFERENCE || `development/${digest(developmentBinding(configuredSeed, request))}`, store = new PrivateStore();

  assert(/^development\/[a-f0-9]{64}$/.test(key), "Invalid development handoff reference");
  const read = async (suffix: string) => (await store.read(`${key}/${suffix}`))?.value;
  const identity = await read("identity.json"), executionId = `${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}`;
  const seed = identity?.seed ? developmentContext(identity.seed, request.schemaVersion) : configuredSeed, binding = developmentBinding(seed, request);

  assert(seed.workspace === env.REVIEW_WORKSPACE && key === `development/${digest(binding)}` && identity && digest(identity.binding) === digest(binding) && digest(identity.request) === digest(request) && identity.executionId === executionId && identity.engineSha === env.GITHUB_SHA, "Analysis must bind the original request, execution attempt and engine");
  assert(await store.admit(`${key}/analysis/admission.json`, { binding, executionId, engineSha: env.GITHUB_SHA }), "Analysis already attempted; inspect without replay");
  const indexKey = `run-index/${binding.workspace_ref}/${executionId}.json`;
  const indexed = Boolean(await store.read(indexKey).catch(() => undefined));

  const projectIndex = async (name: string, value: unknown) => { if (indexed) await updateRunIndex(store, indexKey, name, value).catch(() => { console.warn("Run inventory update unavailable; rebuild from retained execution records."); }); };

  const save = async (name: string, value: any) => {
    const receipt = value?.backend === "spec-kit" && value?.session
      ? await saveTerminalEvidence(store, `${key}/${name}`, value, "session")
      : await store.put(`${key}/${name}`, value, { create: true });

    await projectIndex(name, value);

    return receipt;
  };

  const status = async (state: string) => { const value = { binding, executionId, state, updatedAt: new Date().toISOString() }; const receipt = await store.put(`${key}/analysis/status.json`, value);

    await projectIndex("analysis/status.json", value);

    return receipt; };

  const project = developmentStatus(binding, executionId, read, save);
  const home = join(env.WORKFLOW_HOME!, "analysis");

  await mkdir(home, { recursive: true, mode: 0o700 });
  const evidence = new ExecutionEvidence(binding, executionId, (suffix, value) => save(`analysis/evidence/${suffix}`, value));

  try {
    await status("running");
    let publicationDiagnostic = 0;
    const docs = new Documents(home, binding.workspace, { deadline: publicationDeadline,
      diagnostic: (value, signal) => store.put(`${key}/analysis/publication/diagnostics/${++publicationDiagnostic}.json`, value, { create: true }, signal) });

    await docs.readyAsync(seed);
    const p = await protocol(env.GITHUB_ULTIMATE_ROOT!);
    const initial = await read("result.json"), retained = await read("progress.json"), primary = await readDevelopmentOutcome(binding, executionId, read);
    const state: DevelopmentProgress = primary?.state ?? retained ?? { schemaVersion: 1, methodology: "implement-review-test", binding, executionId, status: "uncertain", cycle: 0, maxCycles: 6,
      currentStep: "startup-incomplete", nextStep: "inspect-retained-evidence", evaluations: [], history: [] };

    assert(digest(state.binding) === digest(binding) && state.executionId === executionId, "Analysis progress binding mismatch");
    let assessment: unknown;

    if (retained) {
      assessment = await inspectDevelopment(store, key, binding);
      await save("assessment.json", assessment);
    } else assessment = { status: "missing-progress", missingCoverage: ["No retained development progress; role completion cannot be inferred"] };

    const delivery = primary?.delivery ?? initial?.delivery ?? await read("delivery.json") ?? { status: "blocked", reason: "development-incomplete", candidate: state.candidate, receipts: [] };

    await project({ ...state, currentStep: "analyze-evidence", nextStep: "publish-enriched-review" }, { delivery: delivery.status, analysis: "running", reviewUrl: initial?.reportUrl });
    const previousBody = initial?.report ? (await docs.pin(initial.report)).split("\n## Result contract\n")[0] : undefined;
    const draft = await authorDevelopmentReview({ home, docs, request, state, delivery, read, save, evidence, deep: true, assessment, previousBody });
    const thread = developmentThread(binding), name = `threads/${thread}/development/${request.process}.md`;
    const priorRequest = initial?.review ? p.parseReviewRequest(await docs.pin(initial.review.pin)) : undefined;
    const responses = priorRequest ? (await docs.callAsync(["documents", "list", "--workspace", binding.workspace, "--prefix", `review-requests/${priorRequest.request_id}/responses/`, "--limit", "1"])).resources ?? [] : [];
    const successor = priorRequest && responses.length > 0 ? priorRequest.request_id : undefined;
    const requestId = `development-${request.process}-${executionId}${successor ? "-analysis" : ""}`;
    const resultContract = { ...(primary?.resultContract ?? initial?.resultContract ?? { schemaVersion: 2, workspace: binding.workspace, thread, process: request.process, executionId,
      status: state.status, cycle: state.cycle, candidate: state.candidate, testsPassed: state.history.at(-1)?.testsPassed === true,
      evaluations: state.evaluations.map(({ role, candidate, approval }) => ({ role, candidate, approval })), delivery }),
      status: state.status, currentStep: "analysis-complete", nextStep: "human-review", analysis: "complete", reviewRequestId: requestId };

    await save("analysis/publication-intent.json", { requestId, previous: initial?.review?.pin, name, draftHash: digest(draft), resultContract });
    const pin = await docs.save(name, `${draft.body}\n\n## Result contract\n\n\`\`\`json\n${JSON.stringify(resultContract)}\n\`\`\`\n`, initial?.report);
    const review = developmentReviewRequest(state, draft, pin, successor);

    if (priorRequest && !successor) { Object.assign(review, { created_at: priorRequest.created_at }); }

    p.parseReviewRequest(JSON.stringify(review));
    await save("analysis/request-intent.json", { review, previous: priorRequest && !successor ? initial.review.pin : undefined });
    const publication = await publish(env.GITHUB_ULTIMATE_ROOT!, docs, review, priorRequest && !successor ? initial.review.pin : undefined);

    await save("analysis/result.json", { report: pin, review: publication, resultContract });
    await status("complete");
    await project({ ...state, currentStep: "analysis-complete", nextStep: "human-review" }, { delivery: delivery.status, analysis: "complete", reviewUrl: publication.link }, true);
    console.log(JSON.stringify({ delivery: delivery.status, analysis: "complete", reviewUrl: publication.link }));

    return {analysis:'complete',reportUrl:publication.link};
  } catch (error) {
    await status("failed");
    const state = await read("progress.json"), initial = await read("result.json");

    await project(state ?? { currentStep: "analysis-failed", nextStep: "inspect-retained-evidence", cycle: 0 },
      { delivery: initial?.delivery?.status ?? "uncertain", analysis: "failed", reviewUrl: initial?.reportUrl }, true);

    try { await store.put(`${key}/analysis/error.json`, { message: error instanceof Error ? error.message : "Analysis unavailable", publication: privateCommandDiagnostic(error) }, { create: true }, AbortSignal.timeout(5000)); }
    catch { /* Preserve the original failure when diagnostic storage is unavailable. */ }

    throw error;
  } finally { await evidence.close(); }
}

if (process.argv[1] === new URL(import.meta.url).pathname) await main().catch(() => { console.error("Deferred analysis failed; retain the original delivery/review and inspect without replay."); process.exitCode = 1; });
