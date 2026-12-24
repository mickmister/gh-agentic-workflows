import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BundleReviewTools, validateBundle, validateReviewers, writePrivate, type Bundle } from './bundle-review.ts';
import { publishBundleResponses } from './bundle-review-publish.ts';
import { protocol } from './documents.ts';

const pin = (resource: string, text: string) => ({ resource, version_kind: 'git-blob' as const, version: createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0${text}`).digest('hex'), snapshot: 'a'.repeat(40) });

function fixture(): Bundle {
  const text = 'Git owns authored configuration. S3 stores signed outputs.', target = pin('threads/task-test/plan.md', text);
  const request = JSON.stringify({ kind: 'review-request', status: 'published', request_id: 'test', members: [{ id: 'plan', kind: 'document', target }] });

  return { request: { pin: pin('review-requests/test/request.json', request), text: request }, members: [{ id: 'plan', pin: target, text }] };
}

test('bundle verification binds every document to exact manifest/blob bytes', () => {
  const bundle = fixture();

  validateBundle(bundle);
  const changed = structuredClone(bundle);

  changed.members[0].text += ' changed'; assert.throws(() => validateBundle(changed), /blob bytes/);
  const substituted = structuredClone(bundle);

  substituted.members[0].pin.snapshot = 'b'.repeat(40); assert.throws(() => validateBundle(substituted), /pin differs/);
  assert.throws(() => validateBundle({ ...bundle, members: [] }), /members/);
  assert.throws(() => validateReviewers([{ id: 'same', focus: 'a', model: '' }, { id: 'same', focus: 'b', model: '' }]), /reviewer list/);
});
test('publication uses production feedback schema, exact pins and native completion without human approval', { skip: !process.env.GITHUB_ULTIMATE_ROOT }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'bundle-publish-'));

  try {
    const p = await protocol(process.env.GITHUB_ULTIMATE_ROOT!);
    const bundle = fixture();

    bundle.request.text = JSON.stringify({ kind: 'review-request', schema_version: 1, status: 'published', request_id: 'test', revision_id: 'one', workspace: 'test', bead_id: 'task-test', related_beads: [], thread: 'threads/task-test', title: 'Test', purpose: 'Test', question: 'Review', change_kind: 'proposal', members: [{ id: 'plan', kind: 'document', label: 'Plan', target: bundle.members[0].pin }] });
    bundle.request.pin = pin('review-requests/test/request.json', bundle.request.text);
    const reviewer = { id: 'reviewer-1', model: 'test', focus: 'ZFC' }, completed = { role: reviewer.id, sessionId: 'session-one', nativeSessionIds: ['native-one'], model: 'test', request: bundle.request.pin };
    const submission = { reviewer, request: bundle.request.pin, comments: [{ member_id: 'plan', text: 'Add a migration test.' }] };

    await writePrivate(home, 'reviewers.json', [reviewer]);
    await writePrivate(home, 'result.json', { status: 'completed', request: bundle.request.pin, responses: [{ completed, submission }] });
    await writePrivate(home, 'reviewer-1/completed.json', completed); await writePrivate(home, 'reviewer-1/submission.json', submission);
    const { mkdir, writeFile } = await import('node:fs/promises');

    await mkdir(join(home, 'reviewer-1/sessions'));
    const native = JSON.stringify({ type: 'session', id: 'native-one' }) + '\n' + JSON.stringify({ type: 'message', message: { role: 'assistant', stopReason: 'stop', content: [] } });

    await writeFile(join(home, 'reviewer-1/sessions/session.jsonl'), native);
    let moved = true, writes = 0, published: any;
    const ports = { read: async (name: string) => name === bundle.request.pin.resource ? { name, version: moved ? 'b'.repeat(40) : bundle.request.pin.version, commit: bundle.request.pin.snapshot, text: bundle.request.text } : published,
      save: async (name: string, text: string) => { writes++; published = { name, text, version: pin(name, text).version, commit: 'c'.repeat(40) };

        return published; } };

    await assert.rejects(publishBundleResponses(home, bundle, 'github:123', p, ports), /advanced/); assert.equal(writes, 0);
    moved = false;
    await writeFile(join(home, 'reviewer-1/sessions/session.jsonl'), native.replace('"stop"', '"error"'));
    await assert.rejects(publishBundleResponses(home, bundle, 'github:123', p, ports), /did not finish/); assert.equal(writes, 0);
    await writeFile(join(home, 'reviewer-1/sessions/session.jsonl'), native);
    const receipts = await publishBundleResponses(home, bundle, 'github:123', p, ports);

    assert.equal(receipts.length, 1);
    const response = p.parseReviewArtifact(published.text);

    assert.deepEqual(response.forms, []); assert.equal(response.intent, 'feedback');
    assert.equal(response.reviewer, 'github:123'); assert.match(response.comments[0].text, /AI-generated review/); assert.match(response.comments[0].text, /not human approval/);
  } finally { await rm(home, { recursive: true, force: true }); }
});
test('review capability is read-only and one attributed submission cannot approve or escape the bundle', async () => {
  const home = await mkdtemp(join(tmpdir(), 'bundle-tools-'));

  try {
    const tools = new BundleReviewTools(fixture(), { id: 'reviewer-1', focus: 'ZFC', model: 'test' }, home);
    const call = (area: string, operation?: string, args?: unknown) => tools.call({ args: { area, operation, args } });

    await assert.rejects(call('execute', 'run', { argv: ['true'] }), /Capability unavailable/);
    await assert.rejects(call('response', 'submit', { comments: [{ member_id: 'other', text: 'finding' }] }), /outside bundle/);
    await assert.rejects(call('response', 'submit', { comments: [{ member_id: 'plan', text: 'finding', quote: 'invented quotation' }] }), /Quote/);
    const read: any = await call('documents', 'read', { member_id: 'plan' });

    assert.match(read.text, /Git owns/);
    const result: any = await call('response', 'submit', { comments: [{ member_id: 'plan', text: 'Clarify cache publication failures.', quote: 'S3 stores signed outputs.' }] });

    assert.equal(result.remotePersisted, false); assert.equal(result.phaseApproval, false);
    const submission = JSON.parse(await readFile(join(home, 'submission.json'), 'utf8'));

    assert.equal(submission.reviewer.id, 'reviewer-1');
    await assert.rejects(call('response', 'submit', { comments: submission.comments }), /already submitted/);
  } finally { await rm(home, { recursive: true, force: true }); }
});
