import { connectWorkflowStdio } from './mcp.ts';
import type { ContextFactory, ToolName } from './definitions.ts';

export async function connectStdio(contextFor: ContextFactory, allowed: readonly ToolName[]) {
  return connectWorkflowStdio(contextFor, allowed);
}
