import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { createMcpServer } from './mcp.ts';
import type { ContextFactory, ToolName } from './definitions.ts';

export async function connectStdio(contextFor: ContextFactory, allowed: readonly ToolName[]) {
  const server = createMcpServer(contextFor, allowed);
  await server.connect(new StdioServerTransport());
  return server;
}
