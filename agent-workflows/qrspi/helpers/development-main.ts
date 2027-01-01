import { authorizeOperation, authorizeDevelopmentMember } from '../../../.github/integrations/workflows/authorize.ts';
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { assert } from "../../../packages/workflow-runtime/src/validation.ts";
import { developmentContext, developmentBinding, developmentThread } from "./development-context.ts";
import { developmentRequest, resolveDevelopmentRequest } from "./development.ts";
import { runDevelopment } from "./development-run.ts";
import { saveTerminalEvidence } from "../../../packages/workflow-runtime/src/terminal-evidence.ts";
import { finalizeDevelopmentInvocation, retainDevelopmentInvocationFailure, retainDevelopmentOutcome } from "./development-invocation.ts";
import { inspectDevelopment } from "./development-inspect.ts";
import { PrivateStore, digest } from "../../../packages/workflow-runtime/src/storage.ts";
import { GitHub } from "../../../.github/integrations/workflows/github.ts";
import { Documents, protocol, publish } from "./documents.ts";
import { checkoutWorkspace, output } from "../../../.github/integrations/workflows/workspace-host.ts";
import { restoreCollection, localGit, sourceDirectory } from "../../../packages/workflow-runtime/src/workspace-files.ts";
import { Sources } from "./source-tasks.ts";
import { installNativeTools } from "../../../packages/workflow-runtime/src/native-tools.ts";
import { readBeads } from "./beads-context.ts";
import { ExecutionEvidence } from "./execution-evidence.ts";
import { reportFailure } from "../../../packages/workflow-runtime/src/diagnostics.ts";
import { prefetchDevelopmentCache } from "../../../packages/workflow-runtime/src/cache/nix-cache.ts";
import type { DevelopmentDelivery } from "./development-delivery.ts";
import { authorDevelopmentReview, developmentReviewRequest } from "./development-review.ts";
import { developmentStatus } from "./development-status.ts";
import { indexDevelopment, updateRunIndex } from "./run-index.ts";
import { executionTimeoutMs } from "./execution-policy.ts";
import { privateCommandDiagnostic } from "../../../packages/workflow-runtime/src/publication-command.ts";
import { fileURLToPath } from "node:url";

export async function main(options: { definition?: string; reviewBase?: string; candidate?: string; sourceRepository?: string; request?: unknown } = {}) {
  const env = process.env;
  const publicationDeadline = Date.now() + executionTimeoutMs();

  await authorizeOperation(env);
  const request = developmentRequest(options.request ?? JSON.parse(env.DEVELOPMENT_REQUEST!));
  const suppliedContext = JSON.parse(env.NUGS_WORKSPACE_SEED!);
  const seed = developmentContext(request.schemaVersion === 2 && env.DEVELOPMENT_DEFAULT_CONTEXT === "true"
    ? { schema_version: 2, workspace: suppliedContext.workspace, workspace_ref: suppliedContext.workspace_ref, engagement: suppliedContext.engagement }
    : suppliedContext, request.schemaVersion);

  assert(!env.DEVELOPMENT_ENGINE_COMMIT || env.DEVELOPMENT_ENGINE_COMMIT === env.GITHUB_SHA, "Development workflow source changed before dispatch");
  assert(env.REVIEW_WORKSPACE === seed.workspace, "Workspace binding mismatch");
  const binding = developmentBinding(seed, request);

  if (request.schemaVersion === 2 && request.taskRef) assert(request.taskRef.workspace === seed.workspace, "Tracker reference workspace mismatch");

  const key = `development/${digest(binding)}`, store = new PrivateStore();

  if (env.DEVELOPMENT_OPERATION === "inspect") { console.log(JSON.stringify(await inspectDevelopment(store, key, binding)));

    return; }

  assert(request.schemaVersion !== 2 || request.baseCommit === undefined, "New standalone work resolves configured branches; remove the obsolete baseCommit argument");
  assert(options.reviewBase || env.ALLOW_SOURCE_EFFECTS === "true", "Explicit bound source authority required");

  if (options.reviewBase) assert(request.schemaVersion===2 && request.publishCandidate !== true && request.delivery === undefined && /^[a-f0-9]{40}$/.test(options.reviewBase) && /^[a-f0-9]{40}$/.test(options.candidate ?? ""), "Review-only cannot publish or deliver source");

  assert(env.DEVELOPMENT_OPERATION === "run" && env.WORKFLOW_HOME && env.GITHUB_ULTIMATE_ROOT, "Unknown development operation or missing bootstrap/protocol checkout");
  const home = join(env.WORKFLOW_HOME, "development"), executionId = `${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}`, protocolRoot = env.GITHUB_ULTIMATE_ROOT;

  mkdirSync(home, { recursive: true, mode: 0o700 });
  assert(await store.admit(`${key}/admission.json`, { binding, executionId, requestHash: digest(request), outcome: "admitted-uncertain" }), "Development process already exists; inspect instead of replay");
  await store.put(`${key}/identity.json`, { binding, executionId, request, seed, engineSha: env.GITHUB_SHA }, { create: true });
  const indexKey = await indexDevelopment(store, { binding, executionId, request, engineSha: env.GITHUB_SHA }, env.GITHUB_REPOSITORY!, new Date().toISOString()).catch(() => { console.warn("Run inventory projection unavailable; retained execution remains authoritative."); });

  output("result_reference", key); // Small durable locator, including failed development attempts.
  const read = async (suffix: string) => (await store.read(`${key}/${suffix}`))?.value;
  const rawSave = (suffix: string, value: any) => suffix === "engine.json" || value?.backend === "spec-kit" && value?.session
    ? saveTerminalEvidence(store, `${key}/${suffix}`, value, suffix === "engine.json" ? "state" : "session")
    : store.put(`${key}/${suffix}`, value, suffix === "progress.json" ? undefined : { create: true });
  const project = developmentStatus(binding, executionId, read, rawSave);
  let deliveryState = "pending", reviewUrl: string | undefined;

  const save = async (suffix: string, value: any) => {
    const result = await rawSave(suffix, value);

    if (indexKey) await updateRunIndex(store, indexKey, suffix, value).catch(() => { console.warn("Run inventory update unavailable; rebuild from retained execution records."); });

    if (suffix === "progress.json") await project(value, { delivery: deliveryState, analysis: "pending", reviewUrl });

    return result;
  };

  const evidence = new ExecutionEvidence(binding, executionId, (suffix, value) => save(`evidence/${suffix}`, value));

  return await finalizeDevelopmentInvocation(async () => {
    const docsRoot = join(home, "documents");

    mkdirSync(docsRoot, { recursive: true });
    let publicationDiagnostic = 0;
    const docs = new Documents(docsRoot, binding.workspace, { deadline: publicationDeadline,
      diagnostic: (value, signal) => store.put(`${key}/publication/diagnostics/${++publicationDiagnostic}.json`, value, { create: true }, signal) }), github = new GitHub();

    await docs.readyAsync(seed);
    const p = await protocol(protocolRoot);
    const workspace = await checkoutWorkspace(home, docs, github, binding.workspace);

    if (request.schemaVersion === 1) {
      installNativeTools(home, env.NUGS_STORAGE_URL!);
      restoreCollection(workspace.root, join(home, "native-data"), seed, env.NUGS_STORAGE_URL!);
      await save("bead.json", readBeads(workspace.root, "show", request.bead));
    }

    const member = workspace.members.find(m => m.path === request.member);

    assert(member, "Requested source member not declared");
    authorizeDevelopmentMember(member, env);
    assert(!options.sourceRepository || member.repository===options.sourceRepository, "Review source repository does not match workspace membership");
    const directory = sourceDirectory(workspace.root, workspace.members, member.path);

    if (request.baseCommit) {
      await github.git(directory, ["fetch", "--quiet", "origin", request.baseCommit], member.repository);
      localGit(directory, ["merge-base", "--is-ancestor", request.baseCommit, member.commit]); member.commit = request.baseCommit;
    }

    if (options.candidate) {
      await github.git(directory, ["fetch", "--quiet", "origin", options.candidate], member.repository);
      await github.git(directory, ["fetch", "--quiet", "origin", options.reviewBase!], member.repository);
      localGit(directory, ["merge-base", "--is-ancestor", options.reviewBase!, options.candidate]);
      member.commit = options.candidate;
    }

    const resolvedRequest = resolveDevelopmentRequest(request, workspace.members);
    let cacheReceipt: Awaited<ReturnType<typeof prefetchDevelopmentCache>> = { status: "disabled" };

    if (env.DEVELOPMENT_NIX_CACHE_ENABLED === "true") {
      const cacheTask = join(home, "cache-source");

      localGit(directory, ["worktree", "add", "--quiet", "-b", `development-cache-${executionId}`, cacheTask, resolvedRequest.baseCommit]);

      try { cacheReceipt = await prefetchDevelopmentCache(cacheTask, member.repository, home); }
      finally { localGit(directory, ["worktree", "remove", "--force", cacheTask]); }
    }

    await save("nix-cache.json", cacheReceipt);
    const sources = new Sources(workspace.root, home, workspace.members, github, !options.reviewBase, request.process);

    await save("source-vector.json", { members: workspace.members, manifest: workspace.manifest, request: resolvedRequest });
    const state = await runDevelopment(home, resolvedRequest, sources, binding, executionId, evidence, save, undefined, { read, definition: options.definition, reviewBase: options.reviewBase, delivery: options.reviewBase ? undefined : { read } });

    state.currentStep = "deliver"; state.nextStep = "prepare-initial-review"; state.updatedAt = new Date().toISOString();
    await save("progress.json", state);
    const delivery = (await read("delivery.json") ?? { status: "blocked", reason: options.reviewBase ? "review-only-no-source-delivery" : state.status === "exhausted" ? "budget-exhausted" : "candidate-not-accepted", candidate: state.candidate, receipts: [] }) as DevelopmentDelivery;

    if (!await read("delivery.json")) await save("delivery.json", delivery);

    deliveryState = delivery.status;
    const thread = developmentThread(binding), name = `threads/${thread}/development/${request.process}.md`;
    const requestId = `development-${request.process}-${executionId}`;
    const resultContract = { schemaVersion: 2, workspace: binding.workspace, thread, process: request.process, executionId,
      status: state.status, currentStep: "primary-outcome-retained", nextStep: "prepare-initial-review", cycle: state.cycle, candidate: state.candidate,
      integration: state.integration, destination: state.destination,
      testsPassed: state.history.at(-1)?.testsPassed === true, environmentCache: cacheReceipt, delivery, analysis: "pending", reviewRequestId: requestId,
      evaluations: state.evaluations.map(({ role, candidate, approval }) => ({ role, candidate, approval })) };

    // Persist truth before report authorship/publication and final diagnostic closure.
    // The existing delivery path already requires its mandatory evidence barrier.
    await retainDevelopmentOutcome(state, delivery, resultContract, read, save);
    resultContract.currentStep = "initial-review-ready";
    resultContract.nextStep = "deferred-evidence-analysis";
    await evidence.flush();
    assert(evidence.activeOperations() === 0, "Unresolved execution evidence prevents reporting");
    state.currentStep = "prepare-initial-review"; state.nextStep = "deferred-evidence-analysis";
    await save("progress.json", state);
    const draft = await authorDevelopmentReview({ home, docs, request, state, delivery, read, save, evidence });

    await evidence.flush(); assert(evidence.activeOperations() === 0, "Initial review author did not settle");
    await save("review-author/publication-intent.json", { requestId, name, draftHash: digest(draft), resultContract });
    const pin = await docs.save(name, `${draft.body}\n\n## Analysis status\n\nDeeper native/OTLP analysis and the semantic exit interview are pending.\n\n## Result contract\n\n\`\`\`json\n${JSON.stringify(resultContract)}\n\`\`\`\n`);
    const review = p.parseReviewRequest(JSON.stringify(developmentReviewRequest(state, draft, pin)));

    await save("review-author/request-intent.json", review);
    const publication = await publish(protocolRoot, docs, review);

    reviewUrl = publication.link;
    await save("result.json", { ...state, delivery, report: pin, reportUrl: publication.link, review: publication, requestId, resultContract });
    state.currentStep = delivery.status === "delivered" ? "delivered-review-ready" : "blocked-review-ready";
    await save("progress.json", state);
    await store.put(`${key}/admission.json`, { binding, executionId, requestHash: digest(request), outcome: "settled", status: state.status, delivery: delivery.status });
    output("status", delivery.status); output("candidate", state.candidate!); output("result_reference", key); output("report_url", publication.link);
    console.log(JSON.stringify({ delivery: delivery.status, candidate: state.candidate, reviewUrl: publication.link, analysis: "pending" }));
    assert(options.reviewBase || delivery.status === "delivered", "Development did not deliver source; blocked review and evidence retained");

    return { status: "completed", acceptance: state.status, candidate: state.candidate, reportUrl: publication.link, reference: key, resultContract };
  }, () => evidence.close(), async (error, stage) => {
    const failure = await retainDevelopmentInvocationFailure(binding, executionId, read, save, stage);
    const progress = await read("progress.json").catch(() => undefined);

    if (progress) await project(progress, { delivery: failure.retainedDelivery?.status, reporting: failure.reporting, finalization: "failed" }, true);

    // Expensive native/OTLP decoding belongs to the dependent analysis job.
    console.error(JSON.stringify(await reportFailure("orchestrator", error, () => store.put(`${key}/errors/${executionId}.json`,
      { message: error instanceof Error ? error.message : "Development failure", publication: privateCommandDiagnostic(error) }, { create: true }, AbortSignal.timeout(5000)))));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main().catch(() => { console.error("Development invocation failed; inspect retained evidence without replay."); process.exitCode = 1; });
