import { readFile, realpath, lstat, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createHash } from 'node:crypto';
import { assert } from './validation.ts';

const digest = (text: Buffer) => createHash('sha256').update(text).digest('hex');

/** Trusted host-only launch input, never a workflow/model argument. Selection is
 * caller-owned; hash binding prevents a changed extension from being loaded.
 * This is code provenance, not a sandbox or permission to load untrusted code. */
export async function writeLaunchConfig(directory: string, extension: string, skills: string[] = []) {
  assert(isAbsolute(extension), 'Launch extension must be absolute');
  const path = await realpath(extension), stat = await lstat(path);

  assert(stat.isFile() && path.endsWith('.ts'), 'Launch extension must be a regular TypeScript file');
  const config = join(directory, 'trusted-launch.json');

  await writeFile(config, JSON.stringify({ version: 1, extension: path, sha256: digest(await readFile(path)), skills }), { mode: 0o600 });

  return config;
}

export async function readLaunchConfig(file: string) {
  assert(isAbsolute(file), 'Launch configuration must be absolute');
  const stat = await lstat(file);

  assert(stat.isFile() && !stat.isSymbolicLink() && (stat.mode & 0o077) === 0, 'Untrusted launch configuration');
  const value = JSON.parse(await readFile(file, 'utf8'));

  assert(value.version === 1 && Object.keys(value).sort().join(',') === 'extension,sha256,skills,version' && Array.isArray(value.skills) && value.skills.every((path: unknown) => typeof path === 'string' && isAbsolute(path)) &&
    typeof value.extension === 'string' && isAbsolute(value.extension) && /^[a-f0-9]{64}$/.test(value.sha256), 'Invalid launch configuration');
  assert(await realpath(value.extension) === value.extension && (await lstat(value.extension)).isFile() && value.extension.endsWith('.ts') &&
    digest(await readFile(value.extension)) === value.sha256, 'Launch extension provenance mismatch');

  return value as { version: 1; extension: string; sha256: string; skills: string[] };
}
