import { mkdir, mkdtemp, copyFile, writeFile, readFile, rm, chmod, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { assert } from "../../../packages/workflow-runtime/src/validation.ts";
import { configurePi, nativeFiles, observeNative, finalResponseInstructions } from "../../../packages/workflow-runtime/src/pi.ts";
import { serveTools } from "../../../packages/workflow-runtime/src/tools.ts";
import { WorkspaceTools, type ToolDependencies } from "./workspace-tools.ts";
import { sessionSpan, type ExecutionEvidence } from "./execution-evidence.ts";
import { nativeSessionIds } from "../../../packages/workflow-runtime/src/session.ts";
import type { SessionIdentity, SessionRecord } from "../../../packages/workflow-runtime/src/session.ts";
import { loadPromptFiles } from "../../../packages/workflow-runtime/src/prompt-files.ts";
import { observePi } from "../../../.github/integrations/workflows/live-session.ts";
import { executionTimeoutMs } from "./execution-policy.ts";
import { workspaceLaunchConfig } from './launch-config.ts';
import { tmpdir } from "node:os";
import { AgentResult, resultDigest, type SealedResult } from "../../../packages/workflow-tools/src/agent-result.ts";
import { verifyNative } from "../../../packages/workflow-runtime/src/pi.ts";

export async function specKitTurn(home: string, prompt: string, d: ToolDependencies, session: SessionIdentity,
  archive: (id: string, value: unknown) => Promise<unknown>, record: (value: SessionRecord) => Promise<unknown>, evidence: ExecutionEvidence,
  options: { signal?: AbortSignal; timeoutMs?: number; definition?: "workspace" | "worker" | "setup" | "development-review"; scopedTools?: Pick<WorkspaceTools, "call">;
    persistResult?: (value: unknown) => Promise<void>;
    resultSubmission?: { schema: string; context: unknown; validate(payload: any): unknown;
      read(): Promise<unknown>; write(value: SealedResult): Promise<unknown>; reserve(): Promise<unknown> } } = {}) {
  const timeoutMs = executionTimeoutMs(options.timeoutMs);
  const review = options.definition === "development-review";

  assert(!d.sources.writable && (!d.worker || options.definition === "worker" || options.definition === "setup" || review), "Spec Kit mini-workflows are source-disabled");
  assert(Boolean(options.scopedTools) === review && (!review || ["review-author", "evidence-reader"].includes(session.role)), "Scoped review tools require an assigned development packet author");
  assert(options.definition !== "setup" || d.worker?.role === "setup-author", "Setup workflow requires the assigned setup specialist");
  await configurePi(home);
  const dir = await mkdtemp(join(home, "spec-kit-")), sessions = join(dir, "sessions");

  await mkdir(sessions, { mode: 0o700 });

  if (options.definition) await mkdir(join(dir, ".specify"), { mode: 0o700 });

  await copyFile(join(home, "pi", "models.json"), join(dir, "models.json"));
  const canonical = options.definition === "workspace" || options.definition === "worker", name = options.definition ?? "goals-intake";

  // Canonical workers return methodology-owned report text, not host JSON.
  if (options.resultSubmission) prompt += '\nSubmit your workflow-owned JSON payload with agent_result_submit({key:"primary",payload:...}). Tagged prose is not submission. A receipt ends task-tool permission; then stop.\n';
  else if (options.definition !== "worker") prompt += `\n${finalResponseInstructions}\n`;

  const definition = fileURLToPath(new URL(`../${name}.yml`, import.meta.url));
  const yaml = await readFile(definition, "utf8");

  await writeFile(join(dir, "goals-intake.yml"), yaml, { mode: 0o600 });
  await writeFile(join(dir, "prompt.txt"), (canonical || options.definition === "setup" || review ? "" : "This is the bounded Goals/intake slice. No worker delegation or downstream phase/source work is available in this slice.\n") + prompt, { mode: 0o600 });

  if (d.worker && canonical) {
    assert(d.worker.promptFiles?.length, "Canonical worker requires existing prompt file references");
    await writeFile(join(dir, "selection.json"), JSON.stringify(d.worker.promptFiles), { mode: 0o600 });
    const loaded = await loadPromptFiles(resolve(d.methodology, ".."), d.worker.promptFiles);

    d = { ...d, workerDispatch: loaded.text + "\n\n" + prompt };
  }

  const controller = new AbortController();
  const cancel = () => controller.abort(options.signal?.reason ?? new Error("Spec Kit execution interrupted"));
  const interrupt = () => controller.abort(new Error("Spec Kit execution interrupted"));
  const tools = options.scopedTools ?? new WorkspaceTools({ ...d, allowUnlimitedCommands: d.allowUnlimitedCommands ?? true, signal: controller.signal, evidence, session, dispatch: canonical && !d.worker ? d.dispatch : undefined });
  let completion = false, completionAttempted = false, completionSubmissions = 0;
  const submission = options.resultSubmission ? new AgentResult({ invocation: session.id, session: session.id, occurrence: name,
    contextDigest: await resultDigest({ session, promptDigest: createHash("sha256").update(prompt).digest("hex"), workflowDigest: createHash("sha256").update(yaml).digest("hex"), context: options.resultSubmission.context }),
    schemaDigest: await resultDigest({ schema: options.resultSubmission.schema }) }, options.resultSubmission, payload => options.resultSubmission!.validate(payload), controller.signal) : undefined;
  let toolQueue: Promise<unknown> = Promise.resolve();

  const serial = <T>(action: () => Promise<T>) => { const next = toolQueue.then(action);

    toolQueue = next.catch(() => {});

    return next; };

  const bridge = await serveTools(join(dir, "socket"), { call: call => serial(async () => {
    controller.signal.throwIfAborted();

    if (call.name === "agent_result_submit") {
      assert(submission, "No registered result capability");

      if (completion && !submission.effectsDenied) assert(++completionSubmissions <= 2, "Completion submission/correction allowance exhausted");

      return submission.submit(call.args);
    }

    assert(!completion && !submission?.effectsDenied, "Result completion phase denies task tools");

    return tools.call(call);
  }) }, { names: [...(canonical && !d.worker ? ["workspace_operation", "workspace_workers"] : ["workspace_operation"]), ...(submission ? ["agent_result_submit"] : [])], evidence, session });
  const controlDir = submission ? await mkdtemp(join(tmpdir(), "result-control-")) : undefined;
  const resultBridge = submission ? await serveTools(join(controlDir!, "socket"), { call: call => serial(async () => {
    controller.signal.throwIfAborted();
    const sealed = await submission.read();

    if (call.args.operation === "read") { assert(sealed, "Result pending: completion allowance exhausted");

        return sealed; }

    assert(call.args.operation === "prepare", "Unknown result control operation");

    if (sealed) return { pending: false };

    await stopNative.collect(); verifyNative(stopNative.capture.snapshot());
    assert(!completionAttempted, "Result completion allowance exhausted"); completionAttempted = true; completion = true;
    await options.resultSubmission!.reserve(); controller.signal.throwIfAborted();

    return { pending: true, prompt: 'Your task stopped without a durable result receipt. Submit the result of work ALREADY performed using agent_result_submit with key:"primary". Preserve all findings, rejection and limitations. Task tools are denied. Do not repeat commands, edits, publication or tests. You have this one bounded completion follow-up and one schema correction.' };
  }) }, { names: ["result_control"] }) : undefined;
  let closingBridge: Promise<void> | undefined;
  const closeBridge = () => closingBridge ??= bridge.close();
  const env: NodeJS.ProcessEnv = {};

  for (const key of ["PATH", "HOME", "INFERENCE_BASE_URL", "INFERENCE_API_KEY", "CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET", "WORKFLOW_MODEL", "WORKFLOW_MODEL_METADATA", "WORKFLOW_INFERENCE_RETRY"])
    if (process.env[key]) env[key] = process.env[key];
  Object.assign(env, { PI_CODING_AGENT_DIR: dir, WORKFLOW_TOOL_SOCKET: bridge.socket, WORKFLOW_TOOL_TOKEN: bridge.token,
      WORKSPACE_AGENT_ROLE: canonical && !d.worker ? "orchestrator" : "worker", QRSPI_TURN_DIR: dir, QRSPI_PREPARATION: String(Boolean(d.preparation)), QRSPI_SETUP_AUTHOR: String(options.definition === "setup"), QRSPI_REVIEW_AUTHOR: String(review),
     QRSPI_STEP_RUNNER: fileURLToPath(new URL(canonical ? "spec-kit-file-step.ts" : "./spec-kit-step.ts", import.meta.url)),
      QRSPI_METHODOLOGY: resolve(d.methodology, ".."), WORKFLOW_SOURCE_SHA: session.sourceSha });
  env.WORKFLOW_LAUNCH_CONFIG = await workspaceLaunchConfig(dir);

  if (resultBridge) Object.assign(env, { WORKFLOW_RESULT_TOOL: "true", QRSPI_RESULT_SOCKET: resultBridge.socket, QRSPI_RESULT_TOKEN: resultBridge.token });

  if (canonical || review) {
    env.SPECKIT_INTEGRATION_PI_EXECUTABLE = env.QRSPI_STEP_RUNNER;
    await chmod(env.QRSPI_STEP_RUNNER!, 0o700);
  }

  const stopNative = observeNative(sessions, evidence, session);
  const stopPi = observePi(dir, evidence, session, error => controller.abort(error));
  let child: ReturnType<typeof spawn> | undefined, failure: unknown, output = "", stderr = "", result: any;
  let persistAttempted = false, resultPersisted = false;
  let finish: Awaited<ReturnType<ExecutionEvidence["begin"]>> | undefined;
  let killTimer: ReturnType<typeof setTimeout> | undefined;

  const kill = () => {
    if (controller.signal.aborted) failure ??= controller.signal.reason;

    void readFile(join(dir, "pi-process.json"), "utf8").then(text => { try { process.kill(-JSON.parse(text).pid, "SIGKILL"); } catch {} }).catch(() => {});
    for (const slot of ["resume", "phase", "worker"]) void readFile(join(dir, `pi-${slot}-process.json`), "utf8").then(text => { try { process.kill(-JSON.parse(text).pid, "SIGKILL"); } catch {} }).catch(() => {});

    if (child?.pid) { try { process.kill(-child.pid, "SIGTERM"); } catch {} }

    if (child?.pid && !killTimer) { killTimer = setTimeout(() => { try { process.kill(-child!.pid!, "SIGKILL"); } catch {} }, 5000); killTimer.unref(); }
  };

  const timer = setTimeout(() => controller.abort(new Error(`Spec Kit outer execution deadline exceeded (${timeoutMs} ms)`)), timeoutMs);

  timer.unref();
  options.signal?.addEventListener("abort", cancel, { once: true }); controller.signal.addEventListener("abort", kill, { once: true });
  process.once("SIGINT", interrupt); process.once("SIGTERM", interrupt);

  try {
    options.signal?.throwIfAborted();
    finish = await evidence.begin("session", evidence.scope(session), sessionSpan(session.id));
    await record({ ...session, status: "allocated" });
    controller.signal.throwIfAborted();
    const specify = process.env.QRSPI_SPECIFY ?? resolve(fileURLToPath(new URL("../../../toolchains/spec-kit/.venv/bin/specify", import.meta.url)));

    if (options.definition === "workspace") for (const phase of ["goals", "questions", "research", "handoff"]) {
      const installed = spawn(specify, ["workflow", "add", "--dev", fileURLToPath(new URL(`../${phase}.yml`, import.meta.url))], { cwd: dir, env, stdio: "ignore" });

      assert(await new Promise((ok, fail) => { installed.once("error", fail); installed.once("close", ok); }) === 0, "Mini-workflow installation failed");
      controller.signal.throwIfAborted();
    }

    child = spawn(process.env.QRSPI_SPECIFY ?? resolve(fileURLToPath(new URL("../../../toolchains/spec-kit/.venv/bin/specify", import.meta.url))),
      ["workflow", "run", join(dir, "goals-intake.yml"), "--json"], { cwd: dir, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout!.on("data", chunk => { output += chunk;

      if (Buffer.byteLength(output) > 1_000_000) controller.abort(new Error("Spec Kit output exceeded bound")); });
    child.stderr!.on("data", chunk => { stderr += chunk;

      if (Buffer.byteLength(stderr) > 1_000_000) controller.abort(new Error("Spec Kit stderr exceeded bound")); });
    const code = await new Promise<number | null>((ok, fail) => { child!.once("error", fail); child!.once("exit", ok); });

    controller.signal.throwIfAborted();
    assert(code === 0, "Spec Kit workflow failed; inspect retained private engine evidence");
    const engine = JSON.parse(output);

    assert(engine.status === "completed", "Spec Kit workflow did not complete");
    result = JSON.parse(await readFile(join(dir, "result.json"), "utf8"));
    const nativeStop = await Promise.allSettled([stopNative()]);

    stopNative.validateLocal();
    controller.signal.throwIfAborted();
    assert(stopNative.capture.lastAssistant?.stopReason === "stop", "Direct Pi native settlement missing");

    if (options.persistResult) {
      persistAttempted = true; await options.persistResult(result); resultPersisted = true;
      controller.signal.throwIfAborted();
    }

    if (nativeStop[0].status === "rejected") throw nativeStop[0].reason;

    await stopPi();
    controller.signal.throwIfAborted();

    return result;
  } catch (error) { failure = evidence.failureReason() ?? error; kill();

    throw failure; }
  finally {
    const attempt = async (action: () => Promise<unknown>) => {
      try { await action();

        return true; } catch (error) { failure ??= error;

        return false; }
      finally { if (controller.signal.aborted) failure ??= controller.signal.reason; }
    };

    try {
      const stopped = await Promise.allSettled([stopPi(), stopNative()]);

      failure ??= stopped.find(value => value.status === "rejected")?.reason;

      // A live stdout failure can abort the parent after the trusted engine has
      // written its validated local result. Recover it once; never retry an
      // uncertain persistence attempt and never turn recovery into settlement.
      if (review && options.persistResult && !persistAttempted && evidence.failureReason()) await attempt(async () => {
        stopNative.validateLocal();
        assert(!stopNative.capture.aborted && stopNative.capture.lastAssistant?.stopReason === "stop" &&
          nativeSessionIds(stopNative.capture.snapshot()).length === 1, "Local review result did not settle");
        const file = join(dir, "result.json");

        assert((await stat(file)).size <= 256000, "Local review result exceeds bound");
        const recovered = JSON.parse(await readFile(file, "utf8"));

        persistAttempted = true; await options.persistResult!(recovered); resultPersisted = true; result = recovered;
      });

      let retainedFiles: Record<string, string> = {};

      try { retainedFiles = await nativeFiles(dir, false, { piEventsStreamed: true }); }
      catch (error) { failure ??= error; }

      await attempt(async () => { await finish?.(failure); });
      await attempt(closeBridge);
      await attempt(async () => { await resultBridge?.close();

        if (controlDir) await rm(controlDir, { recursive: true, force: true }); });
      const terminal = () => ({ ...session, nativeSessionIds: nativeSessionIds(stopNative.capture.snapshot()), status: failure ? "failed" as const : "completed" as const });
      const promptSources = (await Promise.all(["resume", "phase", "worker"].map(slot => readFile(join(dir, `${slot}-sources.json`), "utf8").then(JSON.parse).then(value => ({ slot, ...value })).catch(() => null)))).filter(Boolean);
      const archiveSession = () => archive(session.id, { role: session.role, session: terminal(), backend: "spec-kit", events: [], result: { status: terminal().status, miniWorkflow: result?.miniWorkflow }, promptSources, nativeRows: stopNative.capture.rows,
        nativeTruncated: stopNative.capture.truncated, workflowSha256: createHash("sha256").update(yaml).digest("hex"),
        specKitCommit: "980b3d027f4bd7958c35f97f618d854b41320e3f", executionPolicy: { timeoutMs, commands: "inherit-execution-unless-explicit" }, engineOutput: output, engineStderr: stderr,
        native: stopNative.capture.snapshot(), nativeFiles: retainedFiles, piCapture: stopPi.capture.metrics(), resultPersisted,
        piEventsEvidence: { kind: "pi", sessionId: session.id, traceId: evidence.traceId, executionId: session.executionId },
        failure: failure instanceof Error ? failure.message : undefined, phaseApproval: false });
      const archivedStatus = terminal().status;
      const archived = await attempt(archiveSession);

      await attempt(() => record(terminal()));
      await attempt(closeBridge);
      await attempt(() => rm(dir, { recursive: true, force: true }));

      // A late abort can happen inside an async archive/terminal callback. A
      // successfully written provisional success must be superseded, not reused
      // as approval. Do not retry an uncertain failed archive callback.
      if (archived && archivedStatus === "completed" && failure) {
        await attempt(archiveSession);
        await attempt(() => record(terminal()));
      }

      // Late cleanup failures must supersede a provisional successful return.
      // oxlint-disable-next-line no-unsafe-finally
      if (failure) throw failure;
    } finally {
      clearTimeout(timer); clearTimeout(killTimer); options.signal?.removeEventListener("abort", cancel); controller.signal.removeEventListener("abort", kill);
      process.removeListener("SIGINT", interrupt); process.removeListener("SIGTERM", interrupt);

      // Preserve failures observed during final listener cleanup as well.
      // oxlint-disable-next-line no-unsafe-finally
      if (failure) throw failure;
    }
  }
}
