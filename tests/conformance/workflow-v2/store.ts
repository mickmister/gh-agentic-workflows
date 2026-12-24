import { mkdirSync, readFileSync, writeFileSync, renameSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { decodeRecord, encodeRecord, digest, type ConditionalRecords, type Versioned } from '../../../packages/workflow-tools/src/admission.ts';
import { decodeCheckpoint, encodeCheckpoint, type CheckpointObjects } from '../../../packages/workflow-tools/src/recovery.ts';

/** Local filesystem CAS: exclusive mkdir serializes check+rename. Crash-stale locks
 * refuse; never steal. Not PrivateStore ordinary PUT, nor a distributed backend. */
export function store(root: string): ConditionalRecords & CheckpointObjects {
  mkdirSync(root, { recursive: true, mode: 0o700 });

  const path = (id: string) => { if (!/^[a-f0-9]{64}$/.test(id)) throw Error('invalid object key');

    return join(root, id + '.json'); };

  const read = async (id: string): Promise<Versioned | null> => {
    try { const row = JSON.parse(readFileSync(path(id), 'utf8'));

      decodeRecord(JSON.stringify(row.value));

      return row; }
    catch (e: any) { if (e.code === 'ENOENT') return null;

      throw e; }
  };

  return { read, async replace(id, expected, value) {
    const lock = path(id) + '.lock';

    try { mkdirSync(lock, { mode: 0o700 }); } catch (e: any) { if (e.code === 'EEXIST') throw Error('CAS lock busy; reload, no dispatch');

        throw e; }

    try {
      if ((await read(id))?.version !== (expected ?? undefined)) return null;

      const row = { value: decodeRecord(encodeRecord(value)), version: randomUUID() };
      const temp = path(id) + '.' + row.version;

      writeFileSync(temp, JSON.stringify(row), { mode: 0o600, flag: 'wx' }); renameSync(temp, path(id));

        return row;
    } finally { rmdirSync(lock); }
  }, async writeCheckpoint(value) { writeFileSync(path(digest(value)), encodeCheckpoint(value), { mode: 0o600 }); },
  async readCheckpoint(execution, hash) {
    try { const value = decodeCheckpoint(readFileSync(path(hash), 'utf8'));

        return value.execution === execution ? value : null; }
    catch (e: any) { if (e.code === 'ENOENT') return null;

        throw e; }
  } };
}

export function receipt(key: string, input: Record<string, any>) {
  const pin = { repository: 'local/proof', commit: '208bdfe7111f892d6e0e177e26d84d726252d280', path: 'workflow.yml' };

  return { id: 'pending', workspace: 'local-proof', state: 'running' as const, resolved: {
    intent: { workspace: 'local-proof', key, workflow: 'proof-flow', input }, runtime: pin, definition: pin, sources: [],
    policies: { standaloneResult: 'receipt' as const, onboardingStorage: 'configured-store' as const, workflowPublication: 'explicit' as const },
  } };
}
