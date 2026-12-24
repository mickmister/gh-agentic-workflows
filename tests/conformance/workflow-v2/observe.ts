import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../../../packages/workflow-tools/src/admission.ts';
import { verifyNative } from '../../../packages/workflow-runtime/src/pi.ts';
import { publicationProperties, narrowingProperties } from './publication.ts';

/** Independent raw-evidence observer. Named failures are mutation test oracles. */
export function observations(root: string, offlinePublicationPath: string) {
  const read = (name: string) => JSON.parse(readFileSync(join(root, name), 'utf8'));
  const claim = read('claim-evidence.json'), drain = read('drain-evidence.json'), freshDrain = read('fresh-drain-evidence.json'), duplicate = read('duplicate-after-fence.json');
  const invocations = readdirSync(join(root, 'services')).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).map(name => read('services/' + name)).filter(row => row.value?.receipt?.resolved?.intent?.key === 'plan');

  assert.equal(invocations.length, 1, 'StableLogicalGeneration');
  const plan = invocations[0], dispatch = readFileSync(join(root, 'dispatch.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const captures = ['plan', 'continuation', 'independent'].map(key => read(key + '-capture.json'));
  const sessions = dispatch.map(row => readFileSync(row.sessionPath, 'utf8'));

  for (const text of sessions) verifyNative(text.trimEnd().split('\n'));

  for (const capture of captures) {
    assert.equal(capture.code, 0, 'NativeSettlement');
    const events = capture.stdout.trim().split('\n').map(JSON.parse);

    assert(events.some((row: any) => row.type === 'agent_settled'), 'NativeSettlement');
  }

  const checkpoint = read('bundle/checkpoint.json'), pre = read('pre-quiesce-record.json'), published = read('published-record.json');
  const quiescedEntry = checkpoint.entries.find((e: any) => e.path === 'results/' + checkpoint.execution + '.json');

  assert(quiescedEntry?.kind === 'file', 'CheckpointAfterJoinAndDrain');
  const quiesced = JSON.parse(Buffer.from(quiescedEntry.data, 'base64').toString());
  const initial = read('initial.json'), nativeOutcome = JSON.parse(initial.stdout);
  const historicalPublication = { pre, quiesced, published, checkpoint, readback: read('bundle/services/' + published.value.recovery.checkpoint + '.json'), stoppedPayload: { processClosed: initial.code === 0, drain: drain.events, run: nativeOutcome.run_id, status: nativeOutcome.status }, drain, claims: claim.claims.map((c: any) => ({ ...c, before: claim.before })), winner: claim.winner };

  assert(offlinePublicationPath, 'FinalBoundaryEvidenceRequired: ordered publication and strict reduction');
  const offlinePublication = JSON.parse(readFileSync(offlinePublicationPath, 'utf8'));

  return { historicalPublication, offlinePublication, claim, drain, freshDrain, duplicate, plan, dispatch, sessions: sessions.map(text => ({ id: JSON.parse(text.split('\n')[0]).id, users: text.split('\n').filter(line => { try { const row = JSON.parse(line);

          return row.type === 'message' && row.message?.role === 'user'; } catch { return false; } }).length })) };
}

export function properties(actual: ReturnType<typeof observations>) {
  const { claim, drain, freshDrain, duplicate, plan, dispatch } = actual;

  publicationProperties({ ...actual.historicalPublication, drain, winner: claim.winner, claims: claim.claims.map((c: any) => ({ ...c, before: claim.before })) }, false);
  publicationProperties(actual.offlinePublication);
  narrowingProperties(actual.offlinePublication.drain, actual.offlinePublication.freshDrain, actual.offlinePublication.winner, actual.offlinePublication.stale);
  assert.equal(freshDrain.owner, claim.winner.value.recovery.owner, 'StaleAuthorityDenied');
  assert.equal(freshDrain.fence, claim.winner.value.recovery.fence, 'StaleAuthorityDenied');
  assert(freshDrain.events.some((e: any) => e.event === 'narrow-name-refused'), 'StaleAuthorityDenied');
  assert.equal(claim.claims.filter((c: any) => c.status === 'fulfilled').length, 1, 'OneClaimWinner');
  assert(claim.claims.some((c: any) => c.status === 'rejected' && /Stale execution version|CAS lock busy/.test(c.reason)), 'OneClaimWinner');
  assert.equal(claim.winner.value.recovery.fence, claim.before.value.recovery.fence + 1, 'OneClaimWinner');
  assert.match(claim.staleRefusal, /Stale recovery owner\/fence/, 'StaleAuthorityDenied');
  const events = drain.events.map((row: any) => row.event);

  for (const event of ['active-call', 'admission-closed', 'late-refused', 'waiting-observed', 'call-finished', 'drained', 'narrow-name-refused']) assert(events.includes(event), 'CheckpointAfterJoinAndDrain');
  assert(events.indexOf('drained') > events.indexOf('call-finished'), 'CheckpointAfterJoinAndDrain');
  assert.equal(claim.before.value.recovery.state, 'checkpointed', 'CheckpointAfterJoinAndDrain');
  assert.equal(duplicate.created, false, 'StableLogicalGeneration');
  assert.equal(digest(duplicate.before.value.receipt.result), digest(duplicate.after.value.receipt.result), 'StableLogicalGeneration');
  assert.equal(duplicate.before.value.digest, duplicate.after.value.digest, 'StableLogicalGeneration');
  assert.equal(duplicate.dispatchBefore, duplicate.dispatchAfter, 'StableLogicalGeneration');
  assert.match(duplicate.conflict, /Intent key conflict/, 'StableLogicalGeneration');
  assert.equal(plan.value.receipt.resolved.intent.input.logicalGeneration, 'proof-1', 'StableLogicalGeneration');
  assert.equal(dispatch.filter((row: any) => row.key === 'plan').length, 1, 'StableLogicalGeneration');
  assert.equal(actual.sessions[0].id, actual.sessions[1].id, 'NativeSettlement');
  assert.notEqual(actual.sessions[0].id, actual.sessions[2].id, 'NativeSettlement');

  return { fence: claim.winner.value.recovery.fence, winners: 1, generation: 1, staleAttemptDenied: true, drained: true };
}
