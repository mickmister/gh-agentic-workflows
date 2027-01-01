import { lstat, mkdtemp, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { QualificationBoundary } from './qualification.js';

/** Require an existing owned private root, never create an ambient/default root. */
export async function createAttempt(root: string | undefined) {
  if (!root || !isAbsolute(root)) throw Error('Private absolute QUALIFICATION_EVIDENCE_ROOT required');

  const info = await lstat(root);

  if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()) throw Error('Evidence root must be owned and private');

  return mkdtemp(join(root, 'attempt-'));
}

export function snapshot(boundaries: QualificationBoundary[]) {
  // Deep copy: later interviews must never mutate the already-captured main data.
  return structuredClone(boundaries.map(boundary => ({
    role: boundary.role, sessionId: boundary.sessionId, receipts: boundary.receipts, events: boundary.events,
  })));
}

export async function persistExclusive(output: string, name: string, value: unknown) {
  await writeFile(join(output, name), JSON.stringify(value), { mode: 0o600, flag: 'wx', flush: true });
}

/** Start every action independently; errors contain labels only, never exception payloads. */
export async function attemptCleanup(actions: { name: string; run: () => Promise<unknown> }[]) {
  const results = await Promise.all(actions.map(async action => {
    try {
      await action.run();

      return undefined;
    } catch {
      return action.name;
    }
  }));

  return results.filter((name): name is string => name !== undefined);
}
