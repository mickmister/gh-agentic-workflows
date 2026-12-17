import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { assert } from "./validation.ts";
import { boundedText } from "./bounds.ts";
import type { EvidenceSink } from "./evidence-sink.ts";
import type { SessionIdentity } from "./session.ts";
import { classify } from "./diagnostics.ts";
import { NativeFailure } from './native-failure.ts';
import { ResultValidationError } from "../../workflow-tools/src/agent-result.ts";

export type ToolCall = { name: string; args: any; callId: string };

/** Private Unix socket and per-turn capability for the scoped Pi extension. */
export async function serveTools(socket: string, tools: { call(call: ToolCall, signal?: AbortSignal): Promise<unknown> }, options: { evidence?: EvidenceSink; session?: SessionIdentity; names: readonly string[] }) {
  // Unix socket addresses have a small byte limit independent of filesystem
  // path limits. Native sessions may live in deeply nested private workspaces.
  const socketDir = Buffer.byteLength(socket) > 100 ? await mkdtemp(join(tmpdir(), "workflow-tools-")) : undefined;
  if (socketDir) socket = join(socketDir, "socket");
  const token = randomBytes(32).toString("hex");
  let accepting = true, active = 0;
  const drained = new Set<() => void>();
  const controllers = new Set<AbortController>();
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/tool" || req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(403).end(); return;
    }
    if (!accepting) { res.writeHead(403).end(); return; }
    active++;
    const cancellation = new AbortController(); controllers.add(cancellation);
    const disconnect = () => { if (!res.writableEnded) cancellation.abort(new Error('Tool client disconnected')); };
    res.once('close', disconnect);
    let finish: ((error?: unknown) => Promise<void>) | undefined;
    try {
      let bytes = 0; const parts: Buffer[] = [];
      for await (const part of req) {
        bytes += part.length;
        assert(bytes <= 160000, "Tool request exceeds bound");
        parts.push(Buffer.from(part));
      }
      const call = JSON.parse(Buffer.concat(parts).toString("utf8"));
      assert(options.names.includes(call.name), "Tool not permitted");
      assert(typeof call.callId === "string" && call.callId.length <= 200, "Invalid tool call identity");
      finish = await options.evidence?.begin(call.name, { ...options.evidence.scope(options.session), toolCallId: call.callId });
      if (!accepting) throw new Error('Tool admission closed');
      cancellation.signal.throwIfAborted();
      const value = await tools.call(call, cancellation.signal);
      boundedText(JSON.stringify(value), 256000, "tool result");
      const done = finish; finish = undefined;
      await done?.();
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ value }));
    } catch (error) {
      let evidenceRetained = false;
      try {
        if (finish) await finish(error);
        else {
          options.evidence?.event("failed", options.evidence.scope(options.session), {
            privateError: error instanceof Error ? { message: error.message.slice(0, 8000), stack: error.stack?.slice(0, 16000) } : "Non-Error tool failure" });
          await options.evidence?.flush();
        }
        evidenceRetained = Boolean(options.evidence);
      } catch { /* Unavailable evidence never becomes tool success. */ }
      const reason = error instanceof SyntaxError ? "invalid-json" : error instanceof Error && error.message === "Tool not permitted" ? "tool-not-permitted" : "execution-error";
      res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "Tool failed validation or execution; no success may be inferred. Reconcile an uncertain dispatch rather than retrying it.",
        reason, failure: error instanceof NativeFailure ? { category: 'native', kind: error.kind } : classify(error), evidenceRetained: evidenceRetained || error instanceof NativeFailure && Boolean(error.evidenceRef), replayAuthorized: false,
        ...(error instanceof NativeFailure && error.evidenceRef ? { evidenceRef: error.evidenceRef } : {}),
        ...(error instanceof ResultValidationError ? { validationError: error.message.slice(0, 2000) } : {}) }));
    } finally {
      controllers.delete(cancellation);
      res.removeListener('close', disconnect);
      if (--active === 0) for (const done of drained) done();
    }
  });
  server.requestTimeout = 300000;
  try {
    await new Promise<void>((ok, fail) => { server.once("error", fail); server.listen(socket, ok); });
    await chmod(socket, 0o600);
  } catch (error) {
    if (server.listening) await new Promise<void>(ok => server.close(() => ok()));
    if (socketDir) await rm(socketDir, { recursive: true, force: true });
    throw error;
  }
  let closing: Promise<void> | undefined;
  return { socket, token,
    cancel: (reason: unknown) => { accepting = false; for (const controller of controllers) controller.abort(reason); },
    // Force socket shutdown is NOT handler settlement. quiesce remains the settlement witness.
    disconnect: () => { accepting = false; server.closeAllConnections(); },
    // Irreversible admission closure. Waiting includes request parsing, command
    // completion and evidence flush. Aborting the wait never means it drained.
    quiesce: async (signal?: AbortSignal) => {
      accepting = false;
      signal?.throwIfAborted();
      if (!active) return;
      let done!: () => void, abort!: () => void;
      try {
        await new Promise<void>((ok, fail) => {
          done = ok; abort = () => fail(signal!.reason);
          drained.add(done); signal?.addEventListener('abort', abort, { once: true });
          if (signal?.aborted) abort();
        });
      } finally { drained.delete(done); signal?.removeEventListener('abort', abort); }
    }, close: () => closing ??= (async () => {
    accepting = false;
    await new Promise<void>((ok, fail) => server.close(error => error ? fail(error) : ok()));
    if (socketDir) await rm(socketDir, { recursive: true, force: true });
  })() };
}
