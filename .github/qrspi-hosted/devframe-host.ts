import { githubAPI, type ActionsAPI } from './workflow-actions.ts';
import type { DeploymentRead } from '../../packages/workflow-tools/src/deployment.ts';
import { createWorkflowServices, type WorkflowServicesConfig } from './workflow-services.ts';
import { createR2ExecutionRecords } from './r2-records.ts';
import { callWithContext } from '../../packages/workflow-tools/src/cli.ts';
import { connectStdio } from '../../packages/workflow-tools/src/stdio.ts';
import { createPiTools } from '../../packages/workflow-tools/src/pi.ts';
import { createMcpServer } from '../../packages/workflow-tools/src/mcp.ts';
import type { ContextFactory, ToolName } from '../../packages/workflow-tools/src/definitions.ts';

export const lifecycleTools = ['workflow_list', 'workflow_describe', 'workflow_validate', 'workflow_run', 'workflow_status', 'workflow_evidence',
  'workflow_wait', 'workflow_cancel', 'workflow_continue'] as const satisfies readonly ToolName[];
/** Called by an authenticated installation entry, never populated from tool arguments.
 * R2 credentials and API authorization stay in the enclosing trusted host. */
export async function createDevframeHost(config: Omit<WorkflowServicesConfig, 'records' | 'api' | 'read'> & {
  api?: ActionsAPI;
  read?: DeploymentRead;
  r2: Parameters<typeof createR2ExecutionRecords>[0];
  authenticate(callId: string, signal: AbortSignal): Promise<{ actor: string }>;
}) {
  const api = config.api ?? githubAPI();
  const services = await createWorkflowServices({ ...config, api, read: config.read ?? githubDeploymentRead(api), records: createR2ExecutionRecords(config.r2) });
  const contextFor: ContextFactory = async (callId, signal) => {
    const { actor } = await config.authenticate(callId, signal);
    if (!actor) throw new Error('Authentication required');
    return { actor, callId, signal, services, async authorize(tool, input) {
      if (!(lifecycleTools as readonly string[]).includes(tool)) throw new Error('Unsupported capability');
      // Exact handle authorization also occurs inside shared services after decoding.
      if (typeof input.workspace === 'string') await config.authorize(actor, input.workspace, tool);
    } };
  };
  return { contextFor,
    call: (callId: string, signal: AbortSignal, tool: string, input: unknown) => callWithContext(contextFor, callId, signal, tool, input),
    stdio: () => connectStdio(contextFor, lifecycleTools),
    pi: () => createPiTools(contextFor, lifecycleTools),
    mcp: () => createMcpServer(contextFor, lifecycleTools) };
}

/** Authenticated, pinned Git blob reader. Blob API size is checked before decoding. */
export function githubDeploymentRead(api: ActionsAPI): DeploymentRead {
  return async request => {
    const value = await api(`/repos/${request.repository}/contents/${request.path}?ref=${request.commit}`);
    if (value.type !== 'file' || value.encoding !== 'base64' || !Number.isInteger(value.size) || value.size < 0 || value.size > request.maxBytes
      || typeof value.content !== 'string' || value.content.length > Math.ceil(request.maxBytes / 3) * 4 + request.maxBytes / 40 + 100) {
      throw new Error('Invalid bounded pinned Git blob');
    }
    const bytes = Buffer.from(value.content, 'base64');
    if (bytes.length !== value.size || bytes.length > request.maxBytes) throw new Error('Git blob size mismatch');
    return { repository: request.repository, commit: request.commit, path: request.path, type: 'file', text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  };
}
