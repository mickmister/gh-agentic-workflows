import { createPreviewAgents, type PreviewProvision } from '../../agent-transport/preview.js';
import type { provisionPreviewWorkspace } from '../../task-workspace/preview-provision.js';
import type { DevelopPorts } from './contracts.js';
import { createDevelopWorkflow } from './workflow.js';

type ProvisionedWorkspace = Awaited<ReturnType<typeof provisionPreviewWorkspace>>;
export type PreviewPortsConfig = { workspace: ProvisionedWorkspace; agents: PreviewProvision };

/** One assembly per admitted run. Consume the already bound workspace; never
 * rebuild it from launch settings, dropping its preparation pin or authority.
 * Caller owns isolation, role provisioning, native drive/store and run claim.
 */
export function createPreviewPorts(config: PreviewPortsConfig): DevelopPorts {
  const workspace = config?.workspace;

  if (!workspace?.workspace || !config.agents || workspace.cwd !== config.agents.cwd ||
      workspace.pin.cwd !== workspace.cwd || workspace.pin.destination !== workspace.destination ||
      workspace.launches.implementer.cwd !== workspace.cwd || workspace.launches.reviewer.cwd !== workspace.cwd) throw Error('Matching trusted workspace and role provisioning required');

  const pin = structuredClone(workspace.pin);
  const launch = workspace.launches.implementer;
  const options = config.agents.implementer.options;
  const supplied = options.env;

  if ((options.cwd !== undefined && options.cwd !== launch.cwd) ||
      (supplied !== undefined && (Object.keys(supplied).length !== Object.keys(launch.env).length ||
        Object.entries(launch.env).some(([key, value]) => supplied[key] !== value)))) throw Error('Conflicting implementer launch settings');

  // Provisioned launch is the sole source, even when SDK options omit env.
  // Do not retain either caller-owned environment or options objects.
  const env = Object.freeze(structuredClone(launch.env));
  const agents = createPreviewAgents({
    ...config.agents,
    implementer: { ...config.agents.implementer, options: { ...options, cwd: launch.cwd, env } },
  });
  const ports: DevelopPorts = {
    workspace: {
      ...workspace.workspace,
      async prepare(input) {
        if (input.runId !== pin.runId || input.workspace !== pin.cwd) throw Error('Provisioned run/workspace mismatch');

        const work = await workspace.workspace.prepare(input);

        if (work.runId !== pin.runId || work.cwd !== pin.cwd || work.repo !== pin.repo || work.base !== pin.base) throw Error('Provisioned work pin mismatch');

        return work;
      },
    },
    agents,
  };

  return ports;
}

/** Convenience consumer for callers that do not need per-call protection wrapping.
 * Storage callers instead assemble ports once, protect them, then build once.
 */
export function createPreviewDevelop(config: PreviewPortsConfig & { maxRounds?: number }) {
  return { workflow: createDevelopWorkflow(createPreviewPorts(config), { maxRounds: config.maxRounds }) };
}
