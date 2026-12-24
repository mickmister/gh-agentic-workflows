import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createWorkflowMcpHandler } from '../src/mcp.ts';
import type { Invocation, ToolName } from '../src/definitions.ts';

export async function wireRpc(bound: Invocation, method: string, params: object, allowed: readonly ToolName[]) {
  const handler = await createWorkflowMcpHandler(async (callId, signal) => ({ ...bound, callId,
    signal: AbortSignal.any([bound.signal, signal]) }), allowed, () => true);
  const client = new Client({ name: 'fixture', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
  const transport = new StreamableHTTPClientTransport(new URL('http://127.0.0.1/mcp'), {
    fetch: (url, init) => handler.fetch(new Request(url, init), { remoteAddress: '127.0.0.1' }),
  });

  try {
    await client.connect(transport);
    const result = method === 'tools/list' ? await client.listTools() : await client.callTool(params as Parameters<typeof client.callTool>[0]);

    return { result } as { result: any };
  } finally { await client.close(); await handler.dispose(); }
}
