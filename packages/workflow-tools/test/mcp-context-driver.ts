import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { createWorkflowMcpHandler as Factory } from '../src/mcp.ts';

export function qualifyMcpContext(createWorkflowMcpHandler: typeof Factory) {

  void test('genuine adapter wire: trusted concurrent actor isolation, SDK cancellation and drain', async () => {
  const actors = new AsyncLocalStorage<string>();
  const entries = new Map<string, { signal: AbortSignal; callId: string; release(): void }>();
  let entered!: () => void;
  const both = new Promise<void>(ok => { entered = ok; });
  const handler = await createWorkflowMcpHandler(async (callId, signal) => ({ actor: actors.getStore()!, callId, signal,
    async authorize(tool, input) { assert.equal(tool, 'workflow_list');

        if (input.workspace !== 'test') throw Error('workspace denied'); },
    services: { async workflow_list(_input, ctx) {
      await new Promise<void>(release => { entries.set(ctx.actor, { signal: ctx.signal, callId: ctx.callId, release });

            if (entries.size === 2) entered(); });

      return { workflows: [] };
    } },
  }), ['workflow_list'], req => req.headers.get('authorization') === 'Bearer fixture');

  function client(actor: string) {
    const value = new Client({ name: 'fixture', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
    const transport = new StreamableHTTPClientTransport(new URL('http://127.0.0.1/mcp'), {
      requestInit: { headers: { authorization: 'Bearer fixture' } },
      fetch: (url, init) => actors.run(actor, () => handler.fetch(new Request(url, init), { remoteAddress: '127.0.0.1' })),
    });

    return { value, transport };
  }

  const a = client('trusted-a'), b = client('trusted-b');

  try {
    assert.equal((await handler.fetch(new Request('http://127.0.0.1/mcp'))).status, 400);
    assert.equal((await handler.fetch(new Request('http://127.0.0.1/mcp', { headers: { 'mcp-protocol-version': '2026-07-28' } }))).status, 401);
    await a.value.connect(a.transport); await b.value.connect(b.transport);
    assert.deepEqual((await a.value.listTools()).tools.map(tool => tool.name), ['workflow_list']);
    const abort = new AbortController();
    const first = a.value.callTool({ name: 'workflow_list', arguments: { workspace: 'test' } }, { signal: abort.signal });
    const second = b.value.callTool({ name: 'workflow_list', arguments: { workspace: 'test' } }).then(
      value => ({ value }), error => ({ error }));

    await both;
    assert.notEqual(entries.get('trusted-a')!.callId, entries.get('trusted-b')!.callId);
    const cancelled = new Promise<void>(ok => entries.get('trusted-a')!.signal.addEventListener('abort', () => ok(), { once: true }));

    abort.abort(Error('explicit SDK cancellation')); await assert.rejects(first); await cancelled;
    assert.equal(entries.get('trusted-b')!.signal.aborted, false);
    let drained = false; const closing = handler.dispose().then(() => { drained = true; });

    assert.equal(drained, false);
    assert.equal(entries.get('trusted-b')!.signal.aborted, true);
    entries.get('trusted-a')!.release(); entries.get('trusted-b')!.release();
    await second; await closing; // Shutdown may terminate the SDK response; service drain remains mandatory.
  } finally {
    for (const entry of entries.values()) entry.release();
    await a.value.close(); await b.value.close(); await handler.dispose();
  }
  });
  void test('ordinary MCP projection cannot expose internal native agent_invoke', async () => {
  await assert.rejects(createWorkflowMcpHandler(async () => { throw Error('must not bind'); }, ['agent_invoke'], () => true), /Internal native/);
  });

}
