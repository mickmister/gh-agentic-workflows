import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { commit, repository as repositorySchema } from '../../workflow-tools/src/contracts.ts';
const exec = promisify(execFile);
/** Trusted bootstrap helper. URL is always canonical HTTPS; no manifest URL is
 * executed. Fetch full reachable ancestry so a distinct declared base is real. */
export async function checkoutRemotePin(repository: string, tip: string, target: string, env: NodeJS.ProcessEnv, base?: string) {
  repositorySchema.parse(repository); commit.parse(tip); if (base) commit.parse(base);
  await exec('git', ['init', target], { env, timeout: 30000 });
  await exec('git', ['-C', target, 'fetch', '--no-tags', `https://github.com/${repository}.git`, tip], { env, timeout: 120000 });
  await exec('git', ['-C', target, 'checkout', '--detach', 'FETCH_HEAD'], { env, timeout: 30000 });
  const actual = await exec('git', ['-C', target, 'rev-parse', 'HEAD'], { env, timeout: 30000 });
  if (actual.stdout.trim() !== tip) throw Error('Pinned checkout SHA mismatch');
  if (base) await exec('git', ['-C', target, 'merge-base', '--is-ancestor', base, tip], { env, timeout: 30000 });
}
