import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pin } from './workflow-binding.ts';

export type Reviewer = { id: string; focus: string; model: string };
export type Bundle = { request: { pin: Pin; text: string }; members: { id: string; pin: Pin; text: string }[] };
export type Comment = { member_id: string; text: string; quote?: string };

export function verifyBlob(pin: Pin, text: string) {
  assert(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(pin.version) && pin.version_kind === 'git-blob', 'Invalid blob pin');
  const bytes = Buffer.from(text);

  assert(bytes.length <= 256000, 'Bundle member exceeds bound');
  assert.equal(createHash(pin.version.length === 40 ? 'sha1' : 'sha256').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), pin.version, 'Pinned blob bytes differ');
}

export function validateBundle(value: Bundle) {
  verifyBlob(value.request.pin, value.request.text);
  const request = JSON.parse(value.request.text);

  assert(request.kind === 'review-request' && request.status === 'published' && Array.isArray(request.members), 'Published request required');
  assert(value.members.length > 0 && value.members.length <= 64 && new Set(value.members.map(m => m.id)).size === value.members.length, 'Invalid bundle members');
  assert.equal(value.members.length, request.members.length, 'All members must be captured');

  for (const member of value.members) {
    const declared = request.members.find((m: any) => m.id === member.id);

    assert(declared?.kind === 'document', 'This adapter reviews document-only bundles');
    assert.deepEqual(member.pin, declared.target, 'Member pin differs from request'); verifyBlob(member.pin, member.text);
  }

  return request;
}

export function validateReviewers(value: Reviewer[]) {
  assert(Array.isArray(value) && value.length > 0 && value.length <= 16 && new Set(value.map(r => r.id)).size === value.length, 'Invalid reviewer list');
  for (const r of value) assert(/^[a-z][a-z0-9-]{0,39}$/.test(r.id) && typeof r.focus === 'string' && r.focus.length > 0 && r.focus.length <= 4000 && typeof r.model === 'string', 'Invalid reviewer');

  return value;
}

export function validateComments(bundle: Bundle, value: unknown): Comment[] {
  assert(Array.isArray(value) && value.length > 0 && value.length <= 20, 'One to twenty review comments required');

  for (const comment of value) {
    assert(comment && Object.keys(comment).every(k => ['member_id', 'text', 'quote'].includes(k)) && bundle.members.some(m => m.id === comment.member_id), 'Comment member outside bundle');
    assert(typeof comment.text === 'string' && comment.text.trim() && comment.text.length <= 12000, 'Invalid review comment');

    if (comment.quote !== undefined) assert(typeof comment.quote === 'string' && comment.quote.length <= 4000 && bundle.members.find(m => m.id === comment.member_id)!.text.includes(comment.quote), 'Quote is not present in pinned member');
  }

  assert(Buffer.byteLength(JSON.stringify(value)) <= 150000, 'Response exceeds bound');

  return structuredClone(value);
}

/** Read-only bundle capability plus one explicit feedback submission. No shell or delegation. */
export class BundleReviewTools {
  readonly reads = new Set<string>();
  submission?: Comment[];
  private calls = 0;
  readonly bundle: Bundle; readonly reviewer: Reviewer; readonly home: string;
  constructor(bundle: Bundle, reviewer: Reviewer, home: string) { this.bundle = bundle; this.reviewer = reviewer; this.home = home; validateBundle(bundle); }
  async call({ args: call }: { args: any }) {
    assert(++this.calls <= 200, 'Review tool budget exceeded');
    const { area, operation, args = {} } = call;

    if (area === 'help') return { reviewer: this.reviewer, request: this.bundle.request.pin,
      capabilities: { bundle: 'read {}; exact request and member IDs', documents: 'read {member_id,offset?}; pinned text, follow nextOffset', response: 'submit {comments:[{member_id,text,quote?}]}; one local feedback submission, trusted publication after native settlement' },
      authority: 'AI feedback only, never human approval. No source edits, shell, delegation or credentials.' };

    if (area === 'bundle' && operation === 'read') return { pin: this.bundle.request.pin, request: JSON.parse(this.bundle.request.text) };

    if (area === 'documents' && operation === 'read') {
      const member = this.bundle.members.find(m => m.id === args.member_id);

      assert(member, 'Unknown bundle member');
      const offset = args.offset ?? 0;

      assert(Number.isSafeInteger(offset) && offset >= 0, 'Invalid document offset');
      this.reads.add(member.id);

      return { pin: member.pin, text: member.text.slice(offset, offset + 10000), nextOffset: offset + 10000 < member.text.length ? offset + 10000 : null };
    }

    assert(area === 'response' && operation === 'submit' && !this.submission, 'Capability unavailable or response already submitted');
    const comments = validateComments(this.bundle, args.comments);

    // Do not imply remote publication: this queue becomes eligible only after native completion.
    await writeFile(join(this.home, 'submission.json'), JSON.stringify({ reviewer: this.reviewer, request: this.bundle.request.pin, comments }, null, 2), { flag: 'wx', mode: 0o600 });
    this.submission = comments;

    return { status: 'queued', remotePersisted: false, comments: comments.length, phaseApproval: false };
  }
}

export async function writePrivate(home: string, name: string, value: unknown) {
  const file = join(home, name);

  await mkdir(join(file, '..'), { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify(value, null, 2), { mode: 0o600 });
}

export const loadBundle = async (file: string) => { const value = JSON.parse(await readFile(file, 'utf8')) as Bundle;

  validateBundle(value);

  return value; };
