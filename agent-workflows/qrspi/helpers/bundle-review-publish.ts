#!/usr/bin/env -S node --experimental-strip-types
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { protocol } from './documents.ts';
import { loadBundle, validateComments, validateReviewers, writePrivate, type Bundle } from './bundle-review.ts';
import { verifyNative } from '../../../packages/workflow-runtime/src/pi.ts';
import { nativeSessionIds } from '../../../packages/workflow-runtime/src/session.ts';

type Publication = { version: string; commit: string; name: string; text: string };

/** Publisher is the authenticated GitHub principal; AI authorship is explicit in every comment. */
export async function publishBundleResponses(home: string, bundle: Bundle, publisher: string, p: any,
  ports: { read(name: string, snapshot?: string): Promise<Publication>; save(name: string, text: string): Promise<Publication> }) {
  assert(/^github:[1-9][0-9]*$/.test(publisher), 'Authenticated publisher required');
  const request = p.parseReviewRequest(bundle.request.text), result = JSON.parse(await readFile(join(home, 'result.json'), 'utf8'));

  assert.equal(result.status, 'completed'); assert.deepEqual(result.request, bundle.request.pin);
  const observed = await ports.read(bundle.request.pin.resource);

  assert.equal(observed.version, bundle.request.pin.version, 'Bundle advanced; reconcile before publication');
  const assigned = validateReviewers(JSON.parse(await readFile(join(home, 'reviewers.json'), 'utf8')));

  assert.equal(result.responses.length, assigned.length, 'Missing assigned reviewers');
  assert.equal(new Set(result.responses.map((r: any) => r.completed.sessionId)).size, assigned.length, 'Duplicate reviewer sessions');
  assert.deepEqual(result.responses.map((r: any) => r.completed.role).sort(), assigned.map(r => r.id).sort(), 'Reviewer set differs');
  const receipts = [];

  for (const response of result.responses) {
    const { completed, submission } = response;

    assert.deepEqual(completed.request, bundle.request.pin); assert.deepEqual(submission.request, bundle.request.pin);
    assert.equal(completed.role, submission.reviewer.id); assert(/^[a-z][a-z0-9-]{0,39}$/.test(completed.role), 'Invalid role');
    assert.deepEqual(submission.reviewer, assigned.find(r => r.id === completed.role));
    assert.deepEqual(completed, JSON.parse(await readFile(join(home, completed.role, 'completed.json'), 'utf8')));
    assert.deepEqual(submission, JSON.parse(await readFile(join(home, completed.role, 'submission.json'), 'utf8')));
    const comments = validateComments(bundle, submission.comments);
    const native = (await readFile(join(home, completed.role, 'sessions/session.jsonl'), 'utf8')).split('\n').filter(Boolean);

    verifyNative(native);
    assert.deepEqual(nativeSessionIds(native), completed.nativeSessionIds, 'Native identity changed');
    const artifact = p.parseReviewArtifact(JSON.stringify({ kind: 'review-response', schema_version: 1, transport: 'workspace-resources',
      id: `ai-${completed.sessionId}`, request: { id: request.request_id, version: bundle.request.pin.version, snapshot: bundle.request.pin.snapshot },
      reviewer: publisher, intent: 'feedback', forms: [], progress: [],
      comments: comments.map((comment, i) => ({ ...comment, id: `${completed.role}-${i + 1}`, kind: 'content-comment',
        text: `AI-generated review by ${completed.role}; model ${completed.model}; native session ${(completed.nativeSessionIds ?? []).join(', ')}; host session ${completed.sessionId}. Published by ${publisher}. This is agent feedback, not human approval.\n\n${comment.text}` })) }));

    await p.validateReviewArtifact(request, artifact, async (pin: any) => {
      const member = bundle.members.find(m => m.pin.resource === pin.resource && m.pin.version === pin.version);

      assert(member);

      return member.text;
    });
    const name = p.artifactResource(artifact), text = JSON.stringify(artifact, null, 2);

    // Persist intent and use deterministic identities. On uncertain writes inspect before retrying.
    await writePrivate(home, `${completed.role}/publication-intent.json`, { name, text });
    const receipt = await ports.save(name, text), actual = await ports.read(name, receipt.commit);

    assert.equal(actual.version, receipt.version); assert.equal(actual.text, text);
    receipts.push({ role: completed.role, sessionId: completed.sessionId, name, version: actual.version, snapshot: receipt.commit, comments: comments.length });
    await writePrivate(home, `${completed.role}/publication.json`, receipts.at(-1));
  }

  await writePrivate(home, 'publication.json', { publisher, aiGenerated: true, request: bundle.request.pin, receipts, phaseApproval: false });

  return receipts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [output] = process.argv.slice(2);

  assert(output && process.env.GITHUB_ULTIMATE_ROOT, 'Usage: GITHUB_ULTIMATE_ROOT=PINNED_CHECKOUT bundle-review-publish.ts PRIVATE_OUTPUT');
  const home = resolve(output), bundle = await loadBundle(join(home, 'bundle.json'));
  const id = execFileSync('gh', ['api', 'user', '--jq', '.id'], { encoding: 'utf8' }).trim();

  assert.equal(execFileSync('nugs', ['--version'], { encoding: 'utf8' }).trim(), 'nugs 0.1.8');
  const call = (args: string[], input?: string) => JSON.parse(execFileSync('nugs', [...args, ...(process.env.NUGS_STORAGE_URL ? ['--remote', process.env.NUGS_STORAGE_URL] : [])], {
    cwd: process.env.WORKSPACE_ROOT ?? process.cwd(), input, encoding: 'utf8', maxBuffer: 8_000_000, timeout: 180000 }));
  const read = async (name: string, snapshot?: string) => call(['documents', 'read', '--name', name, ...(snapshot ? ['--snapshot', snapshot] : [])]).document;

  const save = async (name: string, text: string) => { const receipt = call(['documents', 'upsert', '--name', name, '--file', '-'], text).receipt;

    return { ...receipt, text }; };

  const receipts = await publishBundleResponses(home, bundle, `github:${id}`, await protocol(process.env.GITHUB_ULTIMATE_ROOT), { read, save });

  console.log(JSON.stringify({ receipts, publisher: `github:${id}`, aiGenerated: true, phaseApproval: false }, null, 2));
}
