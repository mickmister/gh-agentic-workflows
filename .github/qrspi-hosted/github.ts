import { createSign, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { assert } from "./core.ts";

export function gitEnvironment(env: NodeJS.ProcessEnv, repository: string, token: string): NodeJS.ProcessEnv {
  assert(/^[\w.-]+\/[\w.-]+$/.test(repository), "Invalid GitHub repository");
  // Git URL scopes match path components, not arbitrary string prefixes: repo
  // does not match repo.git. Cover only the two canonical forms of this repo.
  return { ...env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: `http.https://github.com/${repository}.git.extraheader`,
    GIT_CONFIG_KEY_1: `http.https://github.com/${repository}.extraheader`,
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
    GIT_CONFIG_VALUE_1: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}` };
}

export type GitDiagnostic = { id: string; repository: string; write: boolean; args: string[];
  status: number | null; signal: string | null; stdout: string; stderr: string; bytes: number[]; truncated: boolean };
export function redactGitDiagnostic(text: string, secrets: string[]) {
  const variants = secrets.filter(Boolean).flatMap(secret => [secret, encodeURIComponent(secret),
    Buffer.from(`x-access-token:${secret}`).toString("base64"), Buffer.from(secret).toString("base64")]);
  for (const secret of variants.sort((a, b) => b.length - a.length)) text = text.split(secret).join("[REDACTED]");
  return text.replace(/(authorization\s*[:=]\s*)(?:basic|bearer)?[^\r\n]*/gi, "$1[REDACTED]")
    .replace(/https:\/\/[^\s/@]+:[^\s/@]+@/gi, "https://[REDACTED]@");
}

/** Host-only App auth. No token or signing key is passed to agent tools or setup. */
export class GitHub {
  private tokens = new Map<string, { token: string; expires: number }>();
  private env: NodeJS.ProcessEnv;
  private transport: typeof fetch;
  private diagnostic?: (value: GitDiagnostic, signal?: AbortSignal) => Promise<unknown>;
  constructor(env = process.env, transport: typeof fetch = fetch,
    diagnostic?: (value: GitDiagnostic, signal?: AbortSignal) => Promise<unknown>) { this.env = env; this.transport = transport; this.diagnostic = diagnostic; }
  private jwt() {
    assert(this.env.AGENT_APP_ID && this.env.AGENT_APP_PRIVATE_KEY, "Missing host App credentials");
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const input = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iat: now - 60, exp: now + 540, iss: this.env.AGENT_APP_ID })}`;
    return `${input}.${createSign("RSA-SHA256").update(input).sign(this.env.AGENT_APP_PRIVATE_KEY, "base64url")}`;
  }
  async api(path: string, token: string, method = "GET", body?: unknown, signal?: AbortSignal) {
    signal?.throwIfAborted();
    assert(path.startsWith("/repos/") || path.startsWith("/app/") || path.startsWith("/repositories/"), "Invalid GitHub API path");
    const timeout = AbortSignal.timeout(30000);
    const response = await this.transport(`https://api.github.com${path}`, { method, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!response.ok) {
      const error = new Error(`GitHub API rejected ${method} ${path.split("?")[0]} (${response.status})`);
      Object.assign(error, { $metadata: { httpStatusCode: response.status } });
      throw error;
    }
    return response.status === 204 ? undefined : response.json();
  }
  async token(repository: string, access: "read" | "write" | "dispatch" | "inspect" | "pull-request" = "read", signal?: AbortSignal) {
    signal?.throwIfAborted();
    assert(/^[\w.-]+\/[\w.-]+$/.test(repository), "Invalid GitHub repository");
    const key = `${repository}:${access}`, cached = this.tokens.get(key);
    if (cached && cached.expires > Date.now() + 120000) return cached.token;
    const jwt = this.jwt();
    const installation = await this.api(`/repos/${repository}/installation`, jwt, "GET", undefined, signal);
    const result = await this.api(`/app/installations/${installation.id}/access_tokens`, jwt, "POST", {
      repositories: [repository.split("/")[1]], permissions: access === "pull-request" ? { contents: "read", pull_requests: "write" }
        : access === "dispatch" || access === "inspect" ? { actions: access === "dispatch" ? "write" : "read", contents: "read" }
        : access === "write" ? { contents: "write", workflows: "write" } : { contents: "read" },
    }, signal);
    signal?.throwIfAborted();
    assert(typeof result.token === "string" && Number.isFinite(Date.parse(result.expires_at)), "Invalid App token response");
    this.tokens.set(key, { token: result.token, expires: Date.parse(result.expires_at) });
    return result.token as string;
  }
  async git(directory: string, args: string[], repository: string, write = false, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const token = await this.token(repository, write ? "write" : "read", signal);
    signal?.throwIfAborted();
    return new Promise<string>((resolve, reject) => {
      const child = spawn("git", ["-C", directory, ...args], { detached: process.platform !== "win32",
        env: gitEnvironment(this.env, repository, token), stdio: ["ignore", "pipe", "pipe"] });
      let failure: unknown, failed = false, killTimer: ReturnType<typeof setTimeout> | undefined;
      const fail = (reason: unknown) => { if (!failed) { failure = reason; failed = true; } };
      const chunks: Buffer[][] = [[], []], sizes = [0, 0];
      const kill = (kind: NodeJS.Signals) => { try { if (child.pid) process.platform === "win32" ? child.kill(kind) : process.kill(-child.pid, kind); } catch {} };
      const stop = (reason: unknown) => {
        fail(reason); kill("SIGTERM");
        if (child.pid && !killTimer) { killTimer = setTimeout(() => kill("SIGKILL"), 5000); killTimer.unref(); }
      };
      const abort = () => stop(signal!.reason);
      const timer = setTimeout(() => stop(new Error("Git transport deadline exceeded (180000 ms)")), 180000); timer.unref();
      for (const [index, stream] of [child.stdout, child.stderr].entries()) stream.on("data", (chunk: Buffer) => {
        sizes[index] += chunk.length;
        if (sizes[index] > 8_000_000) stop(new Error("Git transport output exceeded bound"));
        else chunks[index].push(chunk);
      });
      child.once("error", fail);
      child.once("close", async (code, termination) => {
        // A direct Git exit can close every pipe while a TERM-resistant helper
        // with redirected stdio still owns the group. Do not abandon escalation.
        if (failed) kill("SIGKILL");
        clearTimeout(timer); clearTimeout(killTimer); signal?.removeEventListener("abort", abort);
        const id = randomUUID();
        const secrets = [token, ...[...this.tokens.values()].map(value => value.token),
          ...Object.entries(this.env).filter(([key]) => /TOKEN|SECRET|PASSWORD|PRIVATE_KEY|API_KEY|ACCESS_KEY|AUTHORIZATION/i.test(key)).map(([, value]) => value ?? "")];
        const redact = (text: string) => redactGitDiagnostic(text, secrets);
        try {
          // Evidence I/O has its own short bound. On cancellation we still try to
          // retain the stopped transport observation without extending task effects.
          const diagnosticSignal = AbortSignal.timeout(30000);
          await this.diagnostic?.({ id, repository, write, args: args.map(redact), status: code, signal: termination,
            // Redact before truncation, so a boundary cannot expose half a known token.
            stdout: redact(Buffer.concat(chunks[0]).toString("utf8")).slice(-32000),
            stderr: redact(Buffer.concat(chunks[1]).toString("utf8")).slice(-32000), bytes: sizes,
            truncated: sizes.some(size => size > 32000) }, diagnosticSignal);
        } catch {
          if (!failed) { reject(new Error(`Git diagnostic persistence uncertain (${id}); inspect retained effect intent`)); return; }
        }
        if (failed) reject(failure);
        else if (code !== 0) reject(Object.assign(new Error(`Git transport failed; private diagnostic ${id}`), { status: code, signal: termination, diagnosticId: id }));
        else resolve(Buffer.concat(chunks[0]).toString("utf8").trim());
      });
      signal?.addEventListener("abort", abort, { once: true }); if (signal?.aborted) abort();
    });
  }
}
