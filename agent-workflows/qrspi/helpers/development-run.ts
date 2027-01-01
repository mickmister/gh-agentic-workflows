import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, readFile, writeFile, chmod } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { Ajv } from "ajv";
import { assert } from "../../../packages/workflow-runtime/src/validation.ts";
import type { DevelopmentBinding as Binding } from "./development-context.ts";
import { configurePi } from "../../../packages/workflow-runtime/src/pi.ts";
import { serveTools } from "../../../packages/workflow-runtime/src/tools.ts";
import { Development, developmentEvaluators, type DevelopmentRequest, type DevelopmentRole } from "./development.ts";
import type { Sources } from "./source-tasks.ts";
import type { ExecutionEvidence } from "./execution-evidence.ts";
import { executionTimeoutMs } from "./execution-policy.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export type WorkflowOptions = { reviewBase?: string; definition?: string; inputs?: Record<string, unknown>; timeoutMs?: number; read?: (key: string) => Promise<unknown>; delivery?: { read: (key: string) => Promise<unknown> } };

export async function runDevelopment(home: string, request: DevelopmentRequest, sources: Sources, binding: Binding,
  executionId: string, evidence: ExecutionEvidence, save: (key: string, value: unknown) => Promise<unknown>, signal?: AbortSignal,
  options: WorkflowOptions = {}) {
  const timeoutMs = executionTimeoutMs(options.timeoutMs);
  const yaml = options.definition ?? await readFile(here(options.reviewBase ? "../../review.yml" : "../development.yml"), "utf8");
  // Enforce the selected graph's assignment contract for direct/legacy callers
  // too. Role counts belong to the workflow, not a global runtime restriction.
  const assignmentSchema = parse(yaml, { maxAliasCount: 0 })?.["x-host"]?.inputSchema?.properties?.assignment;

  if (assignmentSchema !== undefined) assert(new Ajv({ strict: true }).compile(assignmentSchema)(request),
    "Development assignment violates selected workflow contract");

  await configurePi(home);
  const controller = new AbortController(), combined = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
  const development = new Development(request, sources, home, binding, executionId, evidence, save, combined, options.reviewBase);

  development.delivery = options.delivery;
  development.readResult = options.read ?? options.delivery?.read;
  const dir = join(home, "engine");

  await mkdir(join(dir, ".specify"), { recursive: true, mode: 0o700 });
  await writeFile(join(dir, "development.yml"), yaml, { mode: 0o600 });
  const socketDir = await mkdtemp(join(tmpdir(), "dev-control-"));
  const bridge = await serveTools(join(socketDir, "socket"), { call: async ({ args, callId }: any) => {
    if (args.operation === "destination") return development.destination(callId);

    if (args.operation === "begin") return development.begin();

    if (args.operation === "review") return development.beginReview();

    if (args.operation === "allocate") return development.allocate(args.role as DevelopmentRole, args.model);

    if (args.operation === "prepare-completion") return development.prepareCompletion(args.role as DevelopmentRole);

    if (args.operation === "complete") return development.complete(args.role as DevelopmentRole);

    if (args.operation === "freeze") return development.freeze();

    assert(args.operation === "assess", "Unknown development operation");

      return development.assess();
  } }, { names: ["development_control"], evidence });

  await chmod(here("development-pi.ts"), 0o700);
  const env: NodeJS.ProcessEnv = {};

  for (const key of ["PATH", "INFERENCE_BASE_URL", "INFERENCE_API_KEY", "CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET", "WORKFLOW_MODEL", "WORKFLOW_MODEL_METADATA", "WORKFLOW_INFERENCE_RETRY"])
    if (process.env[key]) env[key] = process.env[key];
  Object.assign(env, { HOME: dir, DEVELOPMENT_SOCKET: bridge.socket, DEVELOPMENT_TOKEN: bridge.token,
    DEVELOPMENT_STEP: here("development-step.ts"), SPECKIT_INTEGRATION_PI_EXECUTABLE: here("development-pi.ts") });
  let child: ReturnType<typeof spawn> | undefined, output = "", stderr = "", failure: unknown;

  const kill = (signal: NodeJS.Signals) => {
    if (child?.pid) try { process.kill(-child.pid, signal); } catch {}
  };

  let killTimer: ReturnType<typeof setTimeout> | undefined;

  const stop = (reason: unknown = combined.reason ?? new Error("Development execution interrupted")) => {
    failure ??= reason; development.state.status = "uncertain";
    controller.abort(reason); kill("SIGTERM");
    void development.killAgents("SIGTERM");
    killTimer ??= setTimeout(() => { kill("SIGKILL"); void development.killAgents("SIGKILL"); }, 3000);
  };

  const interrupt = () => stop();
  const timer = setTimeout(() => stop(new Error(`Development outer execution deadline exceeded (${timeoutMs} ms)`)), timeoutMs);

  timer.unref();
  combined.addEventListener("abort", interrupt, { once: true }); process.once("SIGTERM", interrupt); process.once("SIGINT", interrupt);

  try {
    combined.throwIfAborted(); await development.progress("starting", options.reviewBase ? "evaluate" : "implement");
    const configured = request.schemaVersion === 2 && request.reviewers === 3 ? {
      agents: developmentEvaluators(request).map(role => ({ role, model: process.env.WORKFLOW_MODEL ?? "" })),
    } : {};
    const inputs = Object.entries({ ...configured, ...options.inputs }).flatMap(([key, value]) => ["--input", `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`]);

    child = spawn(process.env.WORKFLOW_SPECIFY ?? process.env.QRSPI_SPECIFY ?? here("../../../toolchains/spec-kit/.venv/bin/specify"), ["workflow", "run", join(dir, "development.yml"), "--json", ...inputs],
      { cwd: dir, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout!.on("data", chunk => { output += chunk;

      if (Buffer.byteLength(output) > 2_000_000) stop(new Error("Development engine stdout exceeded retention bound")); });
    child.stderr!.on("data", chunk => { stderr += chunk;

      if (Buffer.byteLength(stderr) > 2_000_000) stop(new Error("Development engine stderr exceeded retention bound")); });
    const code = await new Promise<number | null>((resolve, reject) => { child!.once("error", reject); child!.once("close", resolve); });

    combined.throwIfAborted();
    assert(code === 0 && JSON.parse(output).status === "completed" && development.state.status !== "running", "Spec Kit development workflow did not settle");

    return development.state;
  } catch (error) {
    failure = evidence.failureReason() ?? error; stop(); development.state.status = "uncertain";

    try { await development.progress(development.hasPendingResults ? "result-pending" : "execution-interrupted",
      development.hasPendingResults ? "inspect-exact-session-result-pending" : "inspect-retained-evidence-no-blind-replay"); } catch {}

    throw failure;
  } finally {
    const attempt = async (action: () => Promise<unknown>) => { try { await action();

        return true; } catch (error) { failure ??= evidence.failureReason() ?? error;

        return false; } };

    try {
      await attempt(() => development.killAgents("SIGKILL"));
      await attempt(() => development.closeAgents());
      await attempt(() => bridge.close()); await attempt(() => rm(socketDir, { recursive: true, force: true }));
      const saveEngine = () => save("engine.json", { workflow: yaml, output, stderr, executionPolicy: { timeoutMs, commands: "inherit-execution-unless-explicit" }, specKitCommit: "980b3d027f4bd7958c35f97f618d854b41320e3f", failure: failure instanceof Error ? failure.message : null, state: development.state });
      const status = development.state.status, retained = await attempt(saveEngine);

      if (failure) {
        development.state.status = "uncertain";

        if (options.delivery) await attempt(async () => save("finalization-failure.json", {
          status: "uncertain", candidate: development.state.candidate, executionId,
          retainedDelivery: await options.delivery!.read("delivery.json") ?? null,
          effectsReference: "delivery/", publicationMayHaveOccurred: true,
          reason: "Execution finalization failure does not undo or authorize replay of retained source effects",
        }));

        await attempt(() => development.progress(development.hasPendingResults ? "result-pending" : "execution-interrupted",
          development.hasPendingResults ? "inspect-exact-session-result-pending" : "inspect-retained-evidence-no-blind-replay"));

        if (retained && status !== "uncertain") await attempt(saveEngine);

        // Finalization failures must supersede a provisional successful return.
        // oxlint-disable-next-line no-unsafe-finally
        throw failure;
      }
    } finally {
      clearTimeout(timer); clearTimeout(killTimer); combined.removeEventListener("abort", interrupt);
      process.removeListener("SIGTERM", interrupt); process.removeListener("SIGINT", interrupt);
    }
  }
}
