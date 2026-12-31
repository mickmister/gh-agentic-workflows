import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sourceManifests } from './manifest.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

/** Explicit trusted-code opt-in, not discovery and not a sandbox. */
export async function externalWorkflow(file: string) {
  const path = await realpath(file);

  if (!path.endsWith('.ts') || path.endsWith('.d.ts')) throw Error('Workflow must be a trusted .ts module');

  let directory = dirname(path);
  let lock: string | undefined;

  while (true) {
    const found: string[] = [];

    for (const name of ['package-lock.json', 'pnpm-lock.yaml', 'npm-shrinkwrap.json']) {
      try { await readFile(join(directory, name)); found.push(join(directory, name)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }

    if (found.length > 1) throw Error('Use exactly one dependency lockfile');

    if (found.length) { lock = found[0]; break; }

    const parent = dirname(directory);

    if (parent === directory) break;

    directory = parent;
  }

  if (!lock) throw Error('External workflow requires an ancestor dependency lockfile');

  const pin = JSON.stringify({ path, source: hash(await readFile(path, 'utf8')), lock, dependencies: hash(await readFile(lock, 'utf8')) });
  const id = `external-${hash(path)}-${hash(pin)}`;
  const manifests = sourceManifests(path);

  if (manifests.length !== 1) throw Error('Single-module pilot requires exactly one native createWorkflow(...).handler(...)');

  return {
    id, pin, namespace: id,
    manifest: { ...manifests[0], id, version: hash(pin) },
    registration: { version: hash(pin), load: async () => {
      const module = await import(pathToFileURL(path).href);
      const workflow = module.default;

      if (!workflow || typeof workflow !== 'object') throw Error('Export a native createWorkflow(...).handler(...) as default');

      return { ...workflow, id };
    } },
  };
}

export type ExternalWorkflow = Awaited<ReturnType<typeof externalWorkflow>>;
