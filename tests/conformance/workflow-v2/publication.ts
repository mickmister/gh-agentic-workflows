import assert from 'node:assert/strict';
import { digest } from '../../../packages/workflow-tools/src/admission.ts';
import { verifyCheckpoint } from '../../../packages/workflow-tools/src/recovery.ts';

export function publicationProperties(e: any, requireHostOrder = true) {
  const property = 'CheckpointAfterJoinAndDrain';
  const { pre, quiesced, published, checkpoint, readback, drain, stoppedPayload, claims, winner } = e;

  assert.equal(drain.evidenceDigest, digest(drain.events), property);

  for (const row of [pre, quiesced, published]) {
    assert.equal(drain.execution, row.value.receipt.id, property);
    assert.equal(drain.owner, row.value.recovery.owner, property);
    assert.equal(drain.fence, row.value.recovery.fence, property);
    assert.equal(row.value.digest, pre.value.digest, property);
    assert.deepEqual(row.value.receipt, pre.value.receipt, property);
    for (const key of ['occurrence', 'contextDigest', 'environmentDigest', 'deadline', 'continuations']) assert.deepEqual(row.value.recovery[key], pre.value.recovery[key], property);
  }

  assert.equal(pre.value.recovery.state, 'active', property);
  assert.equal(quiesced.value.recovery.state, 'quiesced', property);
  assert.equal(published.value.recovery.state, 'checkpointed', property);
  assert.deepEqual(stoppedPayload.drain, drain.events, property);
  assert.equal(stoppedPayload.processClosed, true, property);
  assert.equal(quiesced.value.recovery.stoppedEvidence, digest(stoppedPayload), property);
  assert.equal(published.value.recovery.stoppedEvidence, digest(stoppedPayload), property);
  assert.equal(published.value.recovery.checkpoint, digest(checkpoint), property);
  assert.deepEqual(readback, checkpoint, property);

  try { verifyCheckpoint(checkpoint, published); } catch { assert.fail(property + ': checkpoint binding'); }

  const events = drain.events.map((r: any) => r.event);

  for (const name of ['admission-closed', 'call-finished', 'drained', 'waiting-observed']) assert(events.includes(name), property);
  assert(events.indexOf('drained') > events.indexOf('call-finished'), property);
  assert.equal(claims.filter((c: any) => c.status === 'fulfilled').length, 1, 'OneClaimWinner');

  for (const claim of claims) {
    assert.deepEqual(claim.before, published, property);

    if (claim.status === 'fulfilled') assert.deepEqual(claim.current, winner, property);
    else assert.match(claim.reason, /CAS lock busy|Stale execution version/, 'OneClaimWinner');
  }

  assert.equal(winner.value.receipt.id, published.value.receipt.id, property);
  assert.equal(winner.value.digest, published.value.digest, property);
  assert.equal(winner.value.recovery.checkpoint, digest(checkpoint), property);
  assert.equal(winner.value.recovery.fence, published.value.recovery.fence + 1, property);
  assert.equal(winner.value.recovery.state, 'active', property);
  assert.notEqual(winner.value.recovery.owner, published.value.recovery.owner, property);
  assert.notEqual(winner.version, published.version, property);
  for (const key of ['occurrence', 'contextDigest', 'environmentDigest', 'deadline', 'stoppedEvidence']) assert.deepEqual(winner.value.recovery[key], published.value.recovery[key], property);
  assert.notEqual(pre.version, quiesced.version, property);
  assert.notEqual(quiesced.version, published.version, property);

  if (requireHostOrder) {
    assert.equal(e.processResult.code, 0, property);
    assert.equal(e.hostDigest, digest(e.host), property);
    assert.deepEqual(e.host.map((r: any) => r.sequence), e.host.map((_: any, i: number) => i), property);

    for (const event of e.host) { assert.equal(event.execution, drain.execution, property); assert.equal(event.owner, drain.owner, property); assert.equal(event.fence, drain.fence, property); }

    const names = e.host.map((r: any) => r.event);
    const required = ['process-close', 'admission-closed', 'call-finished', 'drained', 'quiesced', 'published', 'readback'];
    let last = -1;

    for (const name of required) { const index = names.indexOf(name);

      assert(index > last, property + ': host order ' + name); last = index; }
  }
}

export function narrowingProperties(old: any, fresh: any, winner: any, stale: string) {
  const property = 'StrictAuthorityReduction';

  assert(fresh.capabilities.length < old.capabilities.length, property);
  assert(fresh.capabilities.every((name: string) => old.capabilities.includes(name)), property);
  assert.equal(fresh.owner, winner.value.recovery.owner, property);
  assert.equal(fresh.fence, winner.value.recovery.fence, property);
  assert.equal(old.execution, fresh.execution, property);
  assert.notEqual(old.owner, fresh.owner, property);
  assert.equal(fresh.fence, old.fence + 1, property);
  for (const name of old.capabilities) assert(old.handlerEntries.some((r: any) => r.name === name), property);
  for (const name of fresh.capabilities) assert(fresh.handlerEntries.some((r: any) => r.name === name), property);

  for (const evidence of [old, fresh]) for (const entry of evidence.handlerEntries) {
    assert.equal(entry.execution, evidence.execution, property);
    assert.equal(entry.owner, evidence.owner, property);
    assert.equal(entry.fence, evidence.fence, property);
    assert(evidence.capabilities.includes(entry.name), property);
    assert(evidence.requests.some((r: any) => r.callId === entry.callId && r.status === 200), property);
  }

  for (const name of old.capabilities.filter((n: string) => !fresh.capabilities.includes(n))) {
    assert(fresh.requests.some((r: any) => r.name === name && r.status === 400), property);
    assert(!fresh.handlerEntries.some((r: any) => r.name === name), property);
  }

  assert.match(stale, /Stale recovery owner\/fence/, property);
}
