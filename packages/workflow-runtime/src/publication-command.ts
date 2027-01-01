import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { assert } from "./validation.ts";

export type PublicationOptions = { signal?: AbortSignal; deadline?: number; diagnostic?: (value: unknown, signal: AbortSignal) => Promise<unknown> };
const cancellationDiagnostics = new WeakMap<object, unknown>();

export function privateCommandDiagnostic(error: unknown) {
  if (error && typeof error === "object" && cancellationDiagnostics.has(error)) return cancellationDiagnostics.get(error);

  return error instanceof PublicationCommandError ? error.diagnostic : { category: "publication", message: "Publication validation failed" };
}

/** Observational callbacks cannot hold the owning operation open indefinitely.
 * Production sinks also receive the signal to stop their actual S3 requests. */
export async function publicationObservation<T>(signal: AbortSignal, observe: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();

  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);

    signal.addEventListener("abort", abort, { once: true });

    if (signal.aborted) abort();

    Promise.resolve().then(() => { signal.throwIfAborted();

      return observe(); }).then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

export async function publicationDiagnostic(options: PublicationOptions, value: unknown, signal: AbortSignal) {
  if (options.diagnostic) try { await publicationObservation(signal, () => options.diagnostic!(value, signal)); }
  catch (error) {
    if (signal.aborted && error && typeof error === "object" && !cancellationDiagnostics.has(error)) cancellationDiagnostics.set(error, value);

    throw error;
  }
}

function redact(text: string) {
  for (const [name, value] of Object.entries(process.env))
    if (value && value.length >= 4 && /TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|PRIVATE_KEY/i.test(name)) text = text.split(value).join("[redacted]");

  return text.replace(/https?:\/\/[^\s/@]+:[^\s/@]+@/g, "https://[redacted]@")
    .replace(/Bearer\s+[^\s"']+/gi, "Bearer [redacted]").slice(-8000);
}

export class PublicationCommandError extends Error {
  readonly diagnostic: { category: string; status: number | null; signal: string | null; code?: string; stdout: string; stderr: string };
  readonly operationCode?: string;
  readonly transient: boolean;
  constructor(status: number | null, signal: string | null, stdout: string, stderr: string, code?: string) {
    super("Publication command failed; inspect private diagnostics");
    let failure: any;

    try { failure = JSON.parse(stdout).error; } catch {}

    this.operationCode = typeof failure?.code === "string" ? failure.code : undefined;
    const detail = `${stdout}\n${stderr}`;
    const permanent = /^(conflict|invalid.*|unauthorized|forbidden|access_denied|not_found)$/.test(this.operationCode ?? "") || status === 2 || status === 3 ||
      /authentication failed|permission denied|could not read username|access denied|HTTP (?:401|403)|returned error: (?:401|403)/i.test(detail);
    const remoteFailure = ["fetch_failed", "push_failed", "remote_unavailable", "push_rejected"].includes(this.operationCode ?? "");
    const transientText = /connection reset|connection timed out|temporary failure in name resolution|remote end hung up|unexpected disconnect|empty reply from server|HTTP (?:429|502|503|504)|returned error: (?:429|502|503|504)|cannot lock ref|non-fast-forward/i;

    this.transient = !permanent && (/^(ECONNRESET|ETIMEDOUT|EAI_AGAIN)$/.test(code ?? "") ||
      remoteFailure && transientText.test(detail) || !this.operationCode && status === 1 && transientText.test(stderr));
    this.diagnostic = { category: "publication-command", status, signal, code, stdout: redact(stdout), stderr: redact(stderr) };
  }
}

/** One operation budget, shared by subprocesses, readback and backoff. Never
 * refresh the owning deadline for an individual retry. */
export async function publicationScope<T>(options: PublicationOptions, action: (signal: AbortSignal, deadline: number) => Promise<T>) {
  const inherited = process.env.PUBLICATION_DEADLINE_MS ? Number(process.env.PUBLICATION_DEADLINE_MS) : Infinity;
  const workflowDeadline = process.env.WORKFLOW_EXECUTION_DEADLINE ? Number(process.env.WORKFLOW_EXECUTION_DEADLINE) : Infinity;
  const deadline = Math.min(Date.now() + 180000, options.deadline ?? Infinity, inherited, workflowDeadline);

  assert(Number.isFinite(deadline), "Invalid publication deadline");
  const controller = new AbortController();
  const interrupt = () => controller.abort(new Error("Publication interrupted"));
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(new Error("Publication deadline exceeded")), Math.max(0, deadline - Date.now()));

  process.once("SIGTERM", interrupt); process.once("SIGINT", interrupt);

  try { signal.throwIfAborted(); assert(deadline > Date.now(), "Publication deadline exceeded");

    return await action(signal, deadline); }
  finally { clearTimeout(timer); process.removeListener("SIGTERM", interrupt); process.removeListener("SIGINT", interrupt); }
}

export async function publicationBackoff(attempt: number, signal: AbortSignal) {
  try { await delay(250 * 2 ** (attempt - 1), undefined, { signal }); }
  catch (error) { signal.throwIfAborted();

    throw error; }
}

/** Own the entire process group (review CLI -> transport -> published nugs ->
 * Git), drain bounded pipes and settle child closure before returning. */
export function publicationCommand(bin: string, args: string[], cwd: string, signal: AbortSignal, deadline: number,
  input?: string, extraEnv: NodeJS.ProcessEnv = {}, observeStderr?: (value: string) => Promise<unknown>): Promise<any> {
  signal.throwIfAborted();

  return new Promise((resolve, reject) => {
    const ownGroup = process.platform !== "win32" && process.env.PUBLICATION_OWNED_GROUP !== "true";
    const child = spawn(bin, args, { cwd, detached: ownGroup, stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...extraEnv, PUBLICATION_DEADLINE_MS: String(deadline) } });
    const chunks: Record<string, Buffer[]> = { stdout: [], stderr: [] };
    let bytes = 0, launchCode: string | undefined, stopped = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const kill = (s: NodeJS.Signals) => { try { if (child.pid) ownGroup ? process.kill(-child.pid, s) : child.kill(s); } catch {} };

    const stop = () => { if (stopped) return;

      stopped = true; kill("SIGTERM"); killTimer = setTimeout(() => kill("SIGKILL"), 1000); };

    child.once("error", (error: NodeJS.ErrnoException) => { launchCode = error.code; });
    for (const stream of ["stdout", "stderr"] as const) child[stream].on("data", (chunk: Buffer) => {
      bytes += chunk.length;

      if (bytes <= 32 * 1024 * 1024) chunks[stream].push(chunk); else stop();
    });
    // A child may reject stdin before consuming a full document; EPIPE must not
    // become an uncaught process error or replace the observed exit diagnostic.
    child.stdin.on("error", () => {});
    child.once("exit", () => kill("SIGKILL"));
    child.once("close", (status, termination) => {
      kill("SIGKILL"); clearTimeout(killTimer); signal.removeEventListener("abort", stop);
      const stdout = Buffer.concat(chunks.stdout).toString("utf8"), stderr = Buffer.concat(chunks.stderr).toString("utf8");

      if (signal.aborted) {
        const reason = signal.reason;

        if (reason && typeof reason === "object") cancellationDiagnostics.set(reason, new PublicationCommandError(status, termination, stdout, stderr, launchCode).diagnostic);

        reject(reason);

        return;
      }

      if (status !== 0 || stopped || launchCode) { reject(new PublicationCommandError(status, termination, stdout, stderr, launchCode));

        return; }

      try {
        const value = JSON.parse(stdout);

        if (stderr && observeStderr) void publicationObservation(signal, () => observeStderr(redact(stderr))).then(() => resolve(value), error => {
          if (signal.aborted && error && typeof error === "object") cancellationDiagnostics.set(error, new PublicationCommandError(status, termination, stdout, stderr, launchCode).diagnostic);

          reject(error);
        });
        else resolve(value);
      }
      catch { reject(new PublicationCommandError(status, termination, stdout, stderr, "invalid-json")); }
    });
    signal.addEventListener("abort", stop, { once: true });

    if (signal.aborted) stop();

    child.stdin.end(input);
  });
}
