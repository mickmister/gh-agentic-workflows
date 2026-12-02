import { McpServer } from '@modelcontextprotocol/server';
import { definitions, invoke, failure, type ContextFactory, type ToolName } from './definitions.ts';

/** Official SDK transport may be stdio or HTTP. No handwritten JSON-RPC framing. */
export function createMcpServer(contextFor: ContextFactory, allowed: readonly ToolName[]) {
  const server = new McpServer({ name: 'alohak-workflows', version: '0.0.0' });
  for (const definition of definitions.filter(value => allowed.includes(value.name))) {
    server.registerTool(definition.name, {
      title: definition.agent!.title, description: definition.agent!.description,
      inputSchema: definition.args![0], outputSchema: definition.returns!,
      annotations: { readOnlyHint: definition.agent!.safety === 'read', openWorldHint: true },
    }, async (raw, context) => {
      try {
        const result = await invoke(await contextFor(String(context.mcpReq.id), context.mcpReq.signal), definition.name, raw);
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], structuredContent: result as Record<string, unknown> };
      } catch (error) { return failure(error); }
    });
  }
  return server;
}
