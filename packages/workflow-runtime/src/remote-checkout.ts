import { retainedCommand } from './retained-command.ts';
import { join, dirname } from 'node:path';
import { commit, repository as repositorySchema } from '../../workflow-tools/src/contracts.ts';

/** Trusted bootstrap helper. URL is always canonical HTTPS; no manifest URL is
 * executed. Fetch full reachable ancestry so a distinct declared base is real. */
export async function checkoutRemotePin(repository: string, tip: string, target: string, env: NodeJS.ProcessEnv, base?: string, signal?: AbortSignal, logs = join(dirname(target), 'checkout-logs')) {
  repositorySchema.parse(repository); commit.parse(tip);

  if (base) commit.parse(base);

  const run = (args: string[]) => retainedCommand('git', args, { env, signal, logs });

  await run(['init', target]);
  await run(['-C', target, 'fetch', '--no-tags', `https://github.com/${repository}.git`, tip]);
  await run(['-C', target, 'checkout', '--detach', 'FETCH_HEAD']);
  const actual = await run(['-C', target, 'rev-parse', 'HEAD']);

  if (actual.stdout.trim() !== tip) throw Error('Pinned checkout SHA mismatch');

  if (base) await run(['-C', target, 'merge-base', '--is-ancestor', base, tip]);
}
