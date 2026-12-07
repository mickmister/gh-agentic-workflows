// Shared conditional authority, carried forward from the preserved backend candidate
// 6ad1bff. No expiry, delete, or implicit owner takeover.
import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import { receipt } from './contracts.ts';

export const recordLimit = 256000;
export const hash = z.string().regex(/^[a-f0-9]{64}$/);
const recovery = z.strictObject({
  owner: z.string().uuid(), fence: z.number().int().positive().safe(),
  occurrence: z.string().min(1).max(1000), contextDigest: hash, environmentDigest: hash,
  deadline: z.number().int().positive().safe(), continuations: z.number().int().min(0).max(2),
  observedAt: z.number().int().nonnegative().safe(),
  state: z.enum(['active', 'quiesced', 'checkpointed']),
  checkpoint: hash.optional(), stoppedEvidence: hash.optional(),
});
const stored = z.strictObject({
  version: z.literal(1), generation: z.string().uuid(), actor: z.string().min(1).max(200),
  digest: hash, phase: z.enum(['known-unsent', 'attempted', 'acknowledged']),
  receipt, admittedAt: z.string().datetime().optional(), cancellationDelivery: z.enum(['attempted', 'confirmed']).optional(), cancellationRequested: z.boolean(), recovery: recovery.optional(),
});
export type Admission = z.infer<typeof stored>;
export type Versioned = { value: Admission; version: string };
/** null is create-only; versions are opaque. Implementations MUST provide atomic
 * conditional writes. PrivateStore's check-before-PUT does not satisfy this contract. */
export interface ConditionalRecords {
  read(id: string): Promise<Versioned | null>;
  replace(id: string, expected: string | null, value: Admission): Promise<Versioned | null>;
}
export function canonical(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) throw new Error('Expected JSON');
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical((value as Record<string, unknown>)[key])).join(',') + '}';
}
export const digest = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');
export function decodeRecord(text: string): Admission {
  if (Buffer.byteLength(text) > recordLimit) throw new Error('Execution record exceeds bound');
  const value = stored.parse(JSON.parse(text));
  const { workspace, key } = value.receipt.resolved.intent;
  if (value.receipt.workspace !== workspace || value.receipt.id !== digest([workspace, value.actor, key])
    || value.digest !== digest(value.receipt.resolved)) throw new Error('Stored admission identity mismatch');
  if (value.cancellationDelivery && !value.cancellationRequested) throw new Error('Cancellation delivery without intent');
  if (value.recovery && (value.recovery.fence !== value.recovery.continuations + 1 || value.phase !== 'acknowledged'
    || value.recovery.state !== 'active' && !value.recovery.stoppedEvidence
    || value.recovery.state === 'checkpointed' && !value.recovery.checkpoint)) throw new Error('Invalid recovery lifecycle');
  return value;
}
export function encodeRecord(value: Admission) {
  const body = JSON.stringify(stored.parse(value));
  decodeRecord(body);
  return body;
}
function recoveryTransition(before: Admission['recovery'], after: Admission['recovery']) {
  if (!before) {
    if (after && (after.state !== 'active' || after.fence !== 1 || after.continuations !== 0 || after.checkpoint || after.stoppedEvidence)) throw new Error('Invalid initial recovery owner');
    return;
  }
  if (!after || after.occurrence !== before.occurrence || after.contextDigest !== before.contextDigest
    || after.environmentDigest !== before.environmentDigest || after.deadline > before.deadline
    || after.observedAt < before.observedAt) throw new Error('Recovery identity/budget cannot reset');
  if (digest(before) === digest(after)) return;
  const stable = { ...before, deadline: after.deadline, observedAt: after.observedAt };
  if (digest(stable) === digest(after)) return; // Deadline may only tighten.
  if (before.state === 'active' && after.state === 'quiesced' && after.stoppedEvidence
    && digest({ ...stable, state: 'quiesced', stoppedEvidence: after.stoppedEvidence }) === digest(after)) return;
  if (before.state === 'quiesced' && after.state === 'checkpointed' && after.checkpoint
    && digest({ ...stable, state: 'checkpointed', checkpoint: after.checkpoint }) === digest(after)) return;
  if (before.state === 'checkpointed' && after.state === 'active' && before.owner !== after.owner
    && digest({ ...stable, state: 'active', owner: after.owner, fence: before.fence + 1, continuations: before.continuations + 1 }) === digest(after)) return;
  throw new Error('Invalid recovery transition');
}
export class AdmissionAuthority {
  readonly records: ConditionalRecords;
  constructor(records: ConditionalRecords) { this.records = records; }
  async admit(actor: string, value: z.infer<typeof receipt>) {
    const { workspace, key } = value.resolved.intent;
    const id = digest([workspace, actor, key]), normalized = digest(value.resolved);
    const candidate: Admission = { version: 1, generation: randomUUID(), actor, digest: normalized,
      phase: 'known-unsent', admittedAt: new Date().toISOString(), receipt: receipt.parse({ ...value, id }), cancellationRequested: false };
    encodeRecord(candidate);
    const created = await this.records.replace(id, null, candidate);
    const current = created ?? await this.records.read(id);
    if (!current) throw new Error('Admission disappeared; no dispatch permitted');
    decodeRecord(JSON.stringify(current.value));
    if (current.value.actor !== actor || current.value.digest !== normalized) throw new Error('Intent key conflict');
    return { current, created: !!created };
  }
  async update(current: Versioned, patch: Partial<Pick<Admission, 'phase' | 'receipt' | 'cancellationRequested' | 'cancellationDelivery' | 'recovery'>>) {
    const value = { ...current.value, ...patch, generation: randomUUID() };
    // Cancellation is sticky. Recovery transitions are owned by RecoveryAuthority.
    if (current.value.cancellationRequested && !value.cancellationRequested) throw new Error('Cancellation cannot be cleared');
    if (current.value.cancellationDelivery === 'confirmed' && value.cancellationDelivery !== 'confirmed') throw new Error('Cancellation confirmation cannot regress');
    if (value.cancellationDelivery && !value.cancellationRequested) throw new Error('Cancellation delivery requires intent');
    const phases = ['known-unsent', 'attempted', 'acknowledged'];
    if (phases.indexOf(value.phase) < phases.indexOf(current.value.phase)) throw new Error('Dispatch phase cannot regress');
    recoveryTransition(current.value.recovery, value.recovery);
    encodeRecord(value);
    const next = await this.records.replace(value.receipt.id, current.version, value);
    if (!next) throw new Error('Stale execution version; reload without replay');
    return next;
  }
}
