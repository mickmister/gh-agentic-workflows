import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { createHostContext } from 'devframe/node';
import { createMcpFetchHandler as adapterFetch } from 'devframe/adapters/mcp';
import { z } from 'zod';
import { definitions, invoke, type Invocation, type ContextFactory, type ToolName } from './definitions.ts';

/** Genuine Devframe projection. The reviewed local dependency extension supplies
 * SDK per-call cancellation; Web Request.signal alone does not cover SDK cancel.
 * Authority is bound by the trusted factory, never by tool arguments. */
export function workflowMcpProjection(contextFor: ContextFactory, allowed: readonly ToolName[]) {
  if (allowed.includes('agent_invoke')) throw new Error('Internal native capability cannot be exposed over MCP');

  const calls = new AsyncLocalStorage<Invocation>();
  const requests = new AsyncLocalStorage<AbortSignal>();
  const pending = new Set<Promise<unknown>>();
  const shutdown = new AbortController();

  return {
    requests, pending, shutdown,
    setup(ctx: Awaited<ReturnType<typeof createHostContext>>) {
      for (const definition of definitions.filter(value => allowed.includes(value.name))) {
        ctx.agent.registerTool({ id: definition.name, title: definition.agent!.title, safety: definition.agent!.safety,
          description: definition.agent!.description,
          inputSchema: z.toJSONSchema(definition.args![0], { io: 'input' }), outputSchema: z.toJSONSchema(definition.returns!),
          async handler(raw: unknown) {
            const context = calls.getStore();

            if (!context) throw new Error('Unbound MCP invocation');

            return invoke(context, definition.name, raw);
          } });
      }
    },
    async invokeTool(call: { name: string; context: { mcpReq: { signal: AbortSignal } }; invoke(): Promise<unknown> }) {
      if (!allowed.includes(call.name as ToolName) || call.name === 'agent_invoke') throw new Error('MCP capability denied');

      const signal = AbortSignal.any([call.context.mcpReq.signal, shutdown.signal,
        ...(requests.getStore() ? [requests.getStore()!] : [])]);
      const work = (async () => {
        const context = await contextFor(randomUUID(), signal);

        context.signal.throwIfAborted();

        return calls.run(context, () => call.invoke());
      })();

      pending.add(work);

      try { return await work; } finally { pending.delete(work); }
    },
  };
}

export function disableServicePackages(services: { install: unknown }) {
  Object.defineProperty(services, 'install', { value() { throw Error('Dynamic service packages disabled for workflow MCP'); }, writable: false, configurable: false });
}

export async function createWorkflowMcpHandler(contextFor: ContextFactory, allowed: readonly ToolName[],
  authorization: (request: Request) => boolean | Promise<boolean>, drainMs = 5000) {
  if (!Number.isInteger(drainMs) || drainMs < 1 || drainMs > 30000) throw Error('Explicit bounded MCP drain required');

  const projected = workflowMcpProjection(contextFor, allowed);
  const ctx = await createHostContext({ cwd: tmpdir(), mode: 'dev', host: {
    mountStatic() {}, resolveOrigin: () => 'http://127.0.0.1', getStorageDir: () => tmpdir(),
  } });

  // Fixed canonical registration only. Never install descriptor-selected packages;
  // deny the public extension capability before handing context to the adapter.
  disableServicePackages(ctx.services);
  Object.defineProperty(ctx.views, 'hostStatic', { value() { throw Error('Remote static assets disabled for workflow MCP'); }, writable: false, configurable: false });
  projected.setup(ctx);
  const handler = adapterFetch(ctx, { serverName: 'alohak-workflows', serverVersion: '0.0.0',
    exposeSharedState: false, allowedOrigins: false, authorization, invokeTool: call => projected.invokeTool(call) });

  return {
    async fetch(request: Request, connection?: { remoteAddress?: string }) {
      // Legacy stateless cancellation notifications target another fresh server.
      // This composition deliberately requires the supported modern HTTP era.
      if (request.headers.get('mcp-protocol-version') !== '2026-07-28')
        return new Response('Modern stateless MCP protocol required', { status: 400 });

      if (projected.shutdown.signal.aborted) return new Response('Host closing', { status: 503 });

      // Batch lifetimes are not part of this selected stateless composition.
      // Bound and inspect protocol envelopes, not trusted identities/tool args.
      if (request.method === 'POST') {
        const body = request.clone().body?.getReader();

        if (!body) return new Response('JSON request required', { status: 400 });

        let bytes = 0; const chunks: Uint8Array[] = [];
        const reading = AbortSignal.any([request.signal, projected.shutdown.signal, AbortSignal.timeout(5000)]);
        let cancelRead!: () => void;
        const interrupted = new Promise<never>((_ok, reject) => {
          cancelRead = () => reject(reading.reason);
          reading.addEventListener('abort', cancelRead, { once: true });

          if (reading.aborted) cancelRead();
        });

        try {
          while (true) {
            const item = await Promise.race([body.read(), interrupted]);

            if (item.done) break;

            bytes += item.value.byteLength;

            if (bytes > 128000) return new Response('Request bound exceeded', { status: 413 });

            chunks.push(item.value);
          }

          const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));

          if (Array.isArray(value)) return new Response('MCP batches are unsupported', { status: 400 });
        } catch { return new Response('Invalid JSON request', { status: 400 }); }
        finally { reading.removeEventListener('abort', cancelRead); void body.cancel().catch(() => {}); }
      }

      return projected.requests.run(request.signal, () => handler.fetch(request, connection));
    },
    async dispose() {
      projected.shutdown.abort(new Error('MCP host shutdown'));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), drainMs); });

      try {
        const drained = await Promise.race([Promise.allSettled(projected.pending).then(() => true), deadline]);
        const disposed = await Promise.race([handler.dispose().then(() => true), deadline]);

        return { drained, disposed, unresolvedCalls: projected.pending.size };
      } finally { clearTimeout(timer); }
    },
  };
}

export async function connectWorkflowStdio(contextFor: ContextFactory, allowed: readonly ToolName[]) {
  void contextFor; void allowed;

  throw Error('Stdio composition is not qualified; use the Node loopback modern HTTP host');
}
