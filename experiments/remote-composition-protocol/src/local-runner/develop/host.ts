import { createPreviewAgents, type PreviewProvision } from '../../agent-transport/preview.js';
import { createPreviewWorkspace, type PreviewHost } from '../../task-workspace/preview.js';
import type { DevelopPorts } from './contracts.js';
import { createDevelopWorkflow } from './workflow.js';

/** Trusted in-process assembly, not a sandbox or a CLI default.
 * Caller provisions isolation, native role sessions, explicit models, checks and
 * independent verifyReview authority before assembly. Caller also owns native
 * store/drive, claimSingleRun admission and uncertain-effect reconciliation.
 * One assembly per admitted run; never recreate it to retry uncertain effects.
 */
export function createPreviewDevelop(config: { workspace: PreviewHost; agents: PreviewProvision; maxRounds?: number }) {
  if (!config?.workspace || !config.agents || config.workspace.cwd !== config.agents.cwd) throw Error('Matching trusted workspace and role provisioning required');

  const ports: DevelopPorts = {
    workspace: createPreviewWorkspace(config.workspace),
    agents: createPreviewAgents(config.agents),
  };

  return { workflow: createDevelopWorkflow(ports, { maxRounds: config.maxRounds }) };
}
