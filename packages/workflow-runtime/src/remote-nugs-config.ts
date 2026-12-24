import { mkdir, mkdtemp, writeFile, lstat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

// First-party auth/storage staging stays in trusted TypeScript. No secret bytes
// in argv, logs, Actions outputs or GITHUB_ENV; no ambient workspace attachment.
export async function stageNugsConfig(env: NodeJS.ProcessEnv, root: string): Promise<string | undefined> {
  const raw = env.REMOTE_NUGS_CONFIG_JSON, file = env.REMOTE_NUGS_CONFIG_FILE;

  if (raw && file) throw Error('Ambiguous private nugs configuration');

  if (file) {
    if (!isAbsolute(file)) throw Error('Private absolute nugs config file required');

    const info = await lstat(file);

    if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o777) !== 0o600 || info.size > 256000) throw Error('Private bounded mode-0600 nugs config required');

    return file;
  }

  if (!raw) return undefined;

  if (Buffer.byteLength(raw) > 256000) throw Error('Private nugs configuration exceeds bound');

  try { const value = JSON.parse(raw);

    if (!value || Array.isArray(value) || typeof value !== 'object') throw Error(); }
  catch { throw Error('Invalid private nugs configuration JSON'); }

  await mkdir(root, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(join(root, 'nugs-config-')), target = join(directory, 'config.json');

  await writeFile(target, raw, { mode: 0o600, flag: 'wx' });

  return target;
}
