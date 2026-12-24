import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifyRestored, type Inventory } from './inventory.ts';
import { AdmissionAuthority, digest, type Versioned } from '../../../packages/workflow-tools/src/admission.ts';
import { RecoveryAuthority, verifyCheckpoint } from '../../../packages/workflow-tools/src/recovery.ts';
import { store } from './store.ts';

export type Termination = { processClosed: boolean; liveDescendants: number; cleanupDeadlineExceeded: boolean };

export function assertTermination(evidence: Termination) {
  assert(evidence && evidence.processClosed && evidence.liveDescendants === 0 && !evidence.cleanupDeadlineExceeded, 'UnsupportedContainment: refuse restoration; termination not established');
}

/** Trusted boundary: expectations come from retained admission and selected object,
 * never independent public session/path parameters. Mandatory host termination witness. */
export async function verifiedClaim(root: string, inventory: Inventory, recordsPath: string, current: Versioned, owner: string, termination: Termination, clock = Date.now) {
  assertTermination(termination);
  const services = store(recordsPath), retained = await services.read(current.value.receipt.id);

  assert.deepEqual(retained, current, 'AdmissionBinding: stale or substituted retained record');
  const input = current.value.receipt.resolved.intent.input;

  assert.equal(digest(inventory), current.value.recovery?.contextDigest, 'AdmissionBinding: inventory context');
  assert.equal(digest(inventory), input.resources, 'AdmissionBinding: admitted resources');
  assert.deepEqual(inventory.sourceVector, input.sourceVector, 'AdmissionBinding: source vector');
  const selected = current.value.recovery!.checkpoint;

  assert(selected, 'SelectedCheckpoint: missing selection');
  const checkpoint = await services.readCheckpoint(current.value.receipt.id, selected);

  assert(checkpoint && digest(checkpoint) === selected, 'SelectedCheckpoint: missing/corrupt object');
  verifyCheckpoint(checkpoint, current);
  // Native CLI restores its workspace run state too; an equal engine mirror
  // must not conceal a substituted state at the CLI's actual stable path.
  const nativeEnginePaths = checkpoint.entries.filter(item => item.kind === 'file' && item.path.startsWith('workspace/.specify/workflows/runs/') && item.path.endsWith('/state.json')).map(item => item.path);

  for (const path of [checkpoint.sessionPath, checkpoint.enginePath, ...nativeEnginePaths]) {
    const entry = checkpoint.entries.find(item => item.path === path);

    assert(entry?.kind === 'file', 'SelectedCheckpoint: missing exact entry');
    assert(readFileSync(join(root, path)).equals(Buffer.from(entry.data, 'base64')), 'SelectedCheckpoint: restored native/engine bytes differ');
  }

  const verification = verifyRestored(root, inventory, join(root, checkpoint.sessionPath), checkpoint.session, join(root, checkpoint.enginePath));
  const result = await new RecoveryAuthority(new AdmissionAuthority(services), services, clock).claim(current, owner);

  return { ...result, verification };
}
