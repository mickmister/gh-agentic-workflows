import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import { receipt } from './contracts.ts';

export const recordLimit = 256000;
const stored = z.strictObject({
  version: z.literal(1), generation: z.string().uuid(), actor: z.string().min(1).max(200),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  phase: z.enum(['known-unsent', 'attempted', 'acknowledged']),
  receipt, cancellationRequested: z.boolean(),
});
export type Admission = z.infer<typeof stored>;
export type Versioned = { value: Admission; version: string };
/** null is create-only; versions are opaque, never ordered. No delete/expiry/takeover. */
export interface ConditionalRecords {
  read(id: string): Promise<Versioned | null>;
  replace(id: string, expected: string | null, value: Admission): Promise<Versioned | null>;
}
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical((value as Record<string, unknown>)[key])).join(',') + '}';
  return JSON.stringify(value);
}
export const digest = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');
export function encodeRecord(value: Admission) {
  const body = JSON.stringify(stored.parse(value));
  if (Buffer.byteLength(body) > recordLimit) throw new Error('Execution record exceeds bound');
  return body;
}
export function decodeRecord(text: string) {
  if (Buffer.byteLength(text) > recordLimit) throw new Error('Execution record exceeds bound');
  const value = stored.parse(JSON.parse(text));
  const { workspace, key } = value.receipt.resolved.intent;
  if (value.receipt.workspace !== workspace || value.receipt.id !== digest([workspace, value.actor, key])
    || value.digest !== digest(value.receipt.resolved)) throw new Error('Stored admission identity mismatch');
  return value;
}
export const generation = () => randomUUID();

export class AdmissionAuthority {
  readonly records: ConditionalRecords;
  constructor(records: ConditionalRecords) { this.records = records; }
  async admit(actor: string, value: z.infer<typeof receipt>) {
    const { workspace, key } = value.resolved.intent;
    const id = digest([workspace, actor, key]);
    const normalized = digest(value.resolved);
    const candidate: Admission = { version: 1, generation: generation(), actor, digest: normalized,
      phase: 'known-unsent', receipt: receipt.parse({ ...value, id }), cancellationRequested: false };
    const created = await this.records.replace(id, null, candidate);
    const current = created ?? await this.records.read(id);
    if (!current) throw new Error('Admission disappeared; no dispatch permitted');
    if (current.value.actor !== actor || current.value.digest !== normalized) throw new Error('Intent key conflict');
    return { current, created: !!created };
  }
  async update(current: Versioned, patch: Partial<Pick<Admission, 'phase' | 'receipt' | 'cancellationRequested'>>) {
    const value = { ...current.value, ...patch, generation: generation() };
    const next = await this.records.replace(value.receipt.id, current.version, value);
    if (!next) throw new Error('Stale execution version; reload without replay');
    return next;
  }
}
