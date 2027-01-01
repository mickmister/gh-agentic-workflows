import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { promisify } from 'node:util';
import { provisionPreviewWorkspace, type PreviewProvisionInput } from '../../task-workspace/preview-provision.js';
import type { PreviewProvision } from '../../agent-transport/preview.js';
import type { DevelopPorts, DevelopInput } from './contracts.js';
import type { DevelopHost } from './cli.js';
import { createPreviewPorts } from './host.js';

const exec = promisify(execFile);

type Workspace = Awaited<ReturnType<typeof provisionPreviewWorkspace>>;
export type PreviewWorker = (request: { workflowId: 'develop'; runId: string; input: DevelopInput; ports: DevelopPorts }) => Promise<unknown>;

/** Single-use startup host. Worker owns admission, port protection, native
 * definition construction and drive. No retry, alternate engine or storage.
 */
export function createPreviewDevelopHost(config: {
  setup: Omit<PreviewProvisionInput, 'runId'>;
  agents: (workspace: Workspace) => Promise<PreviewProvision>;
  worker: PreviewWorker;
}): DevelopHost {
  const setup = { ...config.setup, tools: { ...config.setup.tools }, checks: config.setup.checks.map(check => ({ ...check, args: [...check.args] })) };
  const { agents, worker } = config;
  let used = false;

  return async request => {
    const { runId, workspace: source, task } = request;
    const unknown = { runId, status: 'unknown' as const };

    if (used) return unknown;

    used = true;

    try {
      if (await realpath(source) !== setup.source) return unknown;

      let denied = false;
      const workspace = await provisionPreviewWorkspace({ ...setup, runId,
        verifyReview: async (candidate, review) => {
          const allowed = await setup.verifyReview(candidate, review);

          if (!allowed) denied = true;

          return allowed;
        },
      });
      // Keep final verification independent of caller-owned provisioning objects.
      const { cwd, destination } = workspace;
      const env = { ...workspace.launches.implementer.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
      const bound = { ...workspace, pin: structuredClone(workspace.pin), workspace: workspace.workspace,
        launches: structuredClone(workspace.launches) };
      const roles = await agents(workspace);
      const ports = createPreviewPorts({ workspace: bound, agents: roles });
      let integrated: string | undefined;
      let attempted = false;
      const integrate = ports.workspace.integrate;

      ports.workspace.integrate = async (candidate, check, review) => {
        attempted = true;
        denied = false;
        const commit = candidate.commit;
        const result = await integrate(candidate, check, review);

        if (result.commit === commit) integrated = commit;

        return result;
      };

      const result = await worker({ workflowId: 'develop', runId,
        input: { runId, task, workspace: cwd }, ports }) as {
          kind?: string; run?: { runId?: string; workflowId?: string; status?: string; output?: { main?: { status?: string; commit?: string } } };
        };
      const run = result?.run;

      if (result?.kind !== 'completed' || run?.runId !== runId || run.workflowId !== 'develop' || run.status !== 'finished') return unknown;

      const main = run.output?.main;

      const { stdout } = await exec('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null',
        'for-each-ref', '--format=%(refname)%00%(objectname)%00%(symref)', '--', destination], { cwd, env });
      const fields = stdout.trimEnd().split('\0');

      if (fields.length !== 3 || fields[0] !== destination || fields[2] !== '') return unknown;

      if (main?.status === 'blocked' && !integrated && (!attempted || denied) && fields[1] === setup.base) return { runId, status: 'blocked' };

      if (main?.status !== 'integrated' || !integrated || main.commit !== integrated || fields[1] !== integrated) return unknown;

      return { runId, status: 'integrated', commit: integrated };
    } catch {
      return unknown;
    }
  };
}
