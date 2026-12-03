import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { commit } from './contracts.ts';
import { bindActionsExecution, type ActionsRuntime } from './actions-binding.ts';

/** Installation-only loader. The host must supply an already-qualified immutable runtime
 * checkout. It is not an installer, release mechanism, or candidate route activation.
 * API credentials are explicitly injected; never invoke gh auth or inspect vaults here.
 */
export async function loadInstalledActionsBinding(options: {
  checkout: string; release: string;
  config: { repository: string; ref: string; workspace: { handle: string; ref: string }; context: unknown;
    allowSourceEffects: boolean; actorId: number; capabilities: string[]; timeoutSeconds: number };
  api: (path: string, method?: string, body?: unknown, signal?: AbortSignal) => Promise<unknown>;
}) {
  commit.parse(options.release);
  if (!isAbsolute(options.checkout) || !Number.isSafeInteger(options.config.actorId) || options.config.actorId <= 0) throw new Error('Explicit installed runtime and provider actor required');
  const exec = promisify(execFile);
  const git = async (args: string[]) => (await exec('git', args, { cwd: options.checkout, maxBuffer: 128000 })).stdout.trim();
  if (await git(['rev-parse', 'HEAD']) !== options.release || await git(['status', '--porcelain', '--untracked-files=all', '--', '.github/qrspi-hosted', '.github/agent-workflows', '.github/qrspi-spec-kit'])) throw new Error('Installed runtime pin/cleanliness mismatch');
  const load = (file: string) => import(pathToFileURL(join(options.checkout, '.github/qrspi-hosted', file)).href);
  const [actions, contract] = await Promise.all([load('workflow-actions.ts'), load('workflow-contract.ts')]);
  const host = actions.actionsHost(undefined, options.config, options.api);
  const runtime: ActionsRuntime = { validateRequest: contract.validateRequest, digest: contract.digest, engine: contract.engine,
    provider: actions.actionsProvider(options.config, options.api), validate: host.execution.validate };
  return bindActionsExecution(runtime, { ...options.config, release: options.release });
}
