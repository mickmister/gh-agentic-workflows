import { test } from 'node:test';
import { request } from 'node:http';
import assert from 'node:assert/strict';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createWorkflowMcpHandler } from '../src/mcp.ts';
import { tmpdir } from 'node:os';
import { createHostContext } from 'devframe/node';
import { createMcpFetchHandler } from 'devframe/adapters/mcp';
import { serveLocalHttp } from '../../workflow-runtime/src/local-http.ts';

test('patched genuine adapter retains default-hook-omitted wire behavior', async () => {
  const ctx = await createHostContext({ cwd: tmpdir(), mode: 'dev', host: {
    mountStatic() {}, resolveOrigin: () => 'http://127.0.0.1', getStorageDir: () => tmpdir(),
  } });

  ctx.agent.registerTool({ id: 'fixture', title: 'Fixture', description: 'No inference', safety: 'read',
    inputSchema: { type: 'object', properties: {} }, outputSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
    async handler() { return { ok: true }; } });
  const handler = createMcpFetchHandler(ctx, { serverName: 'default-hook-fixture', serverVersion: '1', allowedOrigins: false, authorization: () => true, exposeSharedState: false });
  const socket = await serveLocalHttp(handler, 0);
  const client = new Client({ name: 'default-hook-fixture', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });

  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(socket.url)));
    assert.deepEqual((await client.callTool({ name: 'fixture', arguments: {} })).structuredContent, { ok: true });
  } finally { await client.close(); await handler.dispose(); await socket.close(100); }
});

test('actual loopback SDK HTTP enforces host/origin/auth/protocol and disconnect cancellation', async () => {
  let enter!: () => void, cancelled!: () => void, release!: () => void;
  const entered = new Promise<void>(ok => { enter = ok; });
  const cancellation = new Promise<void>(ok => { cancelled = ok; });
  const held = new Promise<void>(ok => { release = ok; });
  const handler = await createWorkflowMcpHandler(async (callId, signal) => ({ actor: 'trusted-local', callId, signal,
    async authorize() {}, services: { async workflow_list(_input, ctx) {
      ctx.signal.addEventListener('abort', cancelled, { once: true }); enter(); await held;

      return { workflows: [] };
    } } }), ['workflow_list'], request => request.headers.get('authorization') === 'Bearer fixture', 100);
  const socket = await serveLocalHttp(handler, 0);
  const client = new Client({ name: 'socket-fixture', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });

  try {
    const rebound = await new Promise<number | undefined>((ok, fail) => {
      const req = request(socket.url, { headers: { host: 'evil.invalid' } }, res => { res.resume(); ok(res.statusCode); });

      req.once('error', fail); req.end();
    });

    assert.equal(rebound, 404);
    assert.equal((await fetch(socket.url, { headers: { origin: 'https://evil.invalid' } })).status, 403);
    assert.equal((await fetch(socket.url)).status, 400);
    assert.equal((await fetch(socket.url, { headers: { 'mcp-protocol-version': '2026-07-28' } })).status, 401);
    assert.equal((await fetch(socket.url, { method: 'POST', headers: { authorization: 'Bearer fixture', 'mcp-protocol-version': '2026-07-28', 'content-type': 'application/json' }, body: '[]' })).status, 400);
    await client.connect(new StreamableHTTPClientTransport(new URL(socket.url), { requestInit: { headers: { authorization: 'Bearer fixture' } } }));
    assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), ['workflow_list']);
    const abort = new AbortController();
    const call = client.callTool({ name: 'workflow_list', arguments: { workspace: 'test' } }, { signal: abort.signal });

    await entered; abort.abort(Error('explicit client abort'));
    await assert.rejects(call); await cancellation;
    // Handler deliberately ignores cancellation: bounded dispose must report it,
    // not claim that an abort drained the underlying service.
    const report = await handler.dispose();

    assert.equal(report.drained, false); assert.equal(report.unresolvedCalls, 1);
    release();
  } finally { release(); await client.close(); await handler.dispose(); await socket.close(100); }
});
