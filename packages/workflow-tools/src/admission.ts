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

export const sessionHead = z.strictObject({
  parent: hash, harness: z.string().min(1).max(160), nativeId: z.string().uuid(),
  prefixDigest: hash, bytes: z.number().int().positive().safe(), head: hash,
  active: hash.optional(), acquisition: z.string().uuid().optional(),
});
const turnCompletion = z.strictObject({ origin: hash, previousHead: hash.optional(), head: sessionHead.omit({ active: true }) });
const resultBinding = z.strictObject({ invocation: z.string(), session: z.string(), occurrence: z.string(), contextDigest: hash, schemaDigest: hash });
const sealedResult = z.strictObject({ binding: resultBinding, key: z.string(), payload: z.json(),
  receipt: resultBinding.extend({ id: hash, payloadDigest: hash }) });
const stored = z.strictObject({
  version: z.literal(1), generation: z.string().uuid(), actor: z.string().min(1).max(200),
  digest: hash, phase: z.enum(['known-unsent', 'attempted', 'acknowledged']),
  receipt, cancellationRequested: z.boolean(), recovery: recovery.optional(), session: sessionHead.optional(),
  launch: z.union([z.strictObject({ kind: z.literal('local-host'), hostId: z.string().uuid(), installationId: z.never().optional(), userId: z.never().optional(),
    repository: z.string().min(1), workspace: z.string().min(1), policyDigest: hash, sourceEffects: z.array(z.string()) }),
    z.strictObject({ kind: z.enum(['github-app-user', 'github-pat-user']), userId: z.string().regex(/^\d+$/),
    installationId: z.number().int().positive(), repository: z.string().min(1), workspace: z.string().min(1),
    role: z.enum(['write', 'maintain', 'admin']), actions: z.literal('write'), policyDigest: hash.optional(), sourceEffects: z.array(z.string()) })]).optional(),
  completion: turnCompletion.optional(),
  sealedResult: sealedResult.optional(),
  nativeAttempts: z.strictObject({ origins: z.array(hash), runs: z.array(z.string().regex(/^[a-f0-9]{8}$/)) }).optional(),
  // Independent host observations never rewrite completed native/delivery facts.
  hostLifecycle: z.strictObject({
    stage: z.enum(['bootstrap', 'execution', 'retention', 'settled', 'unresolved']),
    observedAt: z.number().int().nonnegative().safe(),
    execution: z.enum(['not-started', 'active', 'settled', 'unknown']),
    retention: z.enum(['not-started', 'partial', 'unknown', 'retained']),
    objects: z.number().int().nonnegative().safe(), bytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    manifest: hash.optional(), manifestLocator: z.string().max(2000).optional(), manifestVersion: z.string().max(200).optional(), reason: z.string().max(200).optional(),
  }).optional(),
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
  const value = stored.parse(JSON.parse(text));
  const { workspace, key } = value.receipt.resolved.intent;

  if (value.receipt.workspace !== workspace || value.receipt.id !== digest([workspace, value.actor, key])
    || value.digest !== digest(value.receipt.resolved)) throw new Error('Stored admission identity mismatch');

  if (value.launch && (value.actor !== (value.launch.kind === 'local-host' ? `local:${value.launch.hostId}` : `github:${value.launch.userId}`) || value.receipt.workspace !== value.launch.workspace)) throw new Error('Launch principal mismatch');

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
  async admit(actor: string, value: z.infer<typeof receipt>, launch?: Admission['launch']) {
    const { workspace, key } = value.resolved.intent;
    const id = digest([workspace, actor, key]), normalized = digest(value.resolved);
    const candidate: Admission = { version: 1, generation: randomUUID(), actor, digest: normalized,
      phase: 'known-unsent', receipt: receipt.parse({ ...value, id }), cancellationRequested: false, ...(launch ? { launch } : {}) };

    encodeRecord(candidate);
    const created = await this.records.replace(id, null, candidate);
    const current = created ?? await this.records.read(id);

    if (!current) throw new Error('Admission disappeared; no dispatch permitted');

    decodeRecord(JSON.stringify(current.value));

    if (current.value.actor !== actor || current.value.digest !== normalized) throw new Error('Intent key conflict');

    return { current, created: !!created };
  }
  async update(current: Versioned, patch: Partial<Pick<Admission, 'phase' | 'receipt' | 'cancellationRequested' | 'recovery' | 'session' | 'completion' | 'hostLifecycle' | 'nativeAttempts' | 'sealedResult'>>) {
    const value = { ...current.value, ...patch, generation: randomUUID() };
    const beforeAttempts = current.value.nativeAttempts, afterAttempts = value.nativeAttempts;

    if (beforeAttempts && (!afterAttempts || beforeAttempts.origins.some(id => !afterAttempts.origins.includes(id))
      || beforeAttempts.runs.some(id => !afterAttempts.runs.includes(id)))) throw Error('Native attempt links are append-only');

    const beforeHost = current.value.hostLifecycle, afterHost = value.hostLifecycle;

    if (beforeHost && (!afterHost || afterHost.observedAt < beforeHost.observedAt
      || afterHost.objects < beforeHost.objects || afterHost.bytes < beforeHost.bytes
      || beforeHost.retention === 'retained' && (afterHost.retention !== 'retained' || afterHost.manifest !== beforeHost.manifest)))
      throw Error('Host lifecycle facts cannot regress');

    if (afterHost?.retention === 'retained' && !afterHost.manifest) throw Error('Retained evidence requires verified manifest');

    // Delivery is a factual original effect, independent of finalizer/status.
    // Once attempted its identity cannot change, and known delivery is sticky.
    const delivery = current.value.receipt.result?.delivery as Record<string, unknown> | undefined;

    if (delivery) {
      const next = value.receipt.result?.delivery as Record<string, unknown> | undefined;

      if (!next || ['key', 'repository', 'branch', 'candidate', 'base'].some(key => next[key] !== delivery[key])
        || delivery.state === 'delivered' && next.state !== 'delivered') throw new Error('Original delivery fact cannot be replaced');
    }

    // Cancellation is sticky. Recovery transitions are owned by RecoveryAuthority.
    if (current.value.cancellationRequested && !value.cancellationRequested) throw new Error('Cancellation cannot be cleared');

    const phases = ['known-unsent', 'attempted', 'acknowledged'];

    if (phases.indexOf(value.phase) < phases.indexOf(current.value.phase)) throw new Error('Dispatch phase cannot regress');

    if (current.value.session) {
      const before = current.value.session, after = value.session;

      if (!after || after.parent !== before.parent || after.harness !== before.harness || after.nativeId !== before.nativeId) throw new Error('Session origin identity cannot change');

      if (before.active && after.active && before.active !== after.active) throw new Error('Session already busy');

      if (!before.active && after.active && (after.prefixDigest !== before.prefixDigest || after.bytes !== before.bytes || after.head !== before.head)) throw new Error('Cannot change head while acquiring session');

      if (!before.active && !after.active && digest(before) !== digest(after)) throw new Error('Session head requires active turn');

      if (before.active && after.active && before.acquisition !== after.acquisition) throw new Error('Session acquisition cannot change');

      if (before.active && !after.active && after.head !== before.active) {
        const owner = await this.records.read(before.active);
        const completion = owner?.value.completion;
        const idle = ({ active: _active, acquisition: _acquisition, ...head }: z.infer<typeof sessionHead>) => head;

        if (!before.acquisition || !owner || owner.value.actor !== current.value.actor || owner.value.receipt.state !== 'completed'
          || !completion || completion.origin !== current.value.receipt.id || completion.head.head !== before.active
          || completion.head.parent !== before.parent || completion.head.nativeId !== before.nativeId || completion.head.harness !== before.harness
          || digest(idle(before)) !== digest(idle(after))) throw new Error('Session completion must match active invocation');
      }
    }

    if (current.value.sealedResult && digest(value.sealedResult) !== digest(current.value.sealedResult)) throw new Error('Sealed result is immutable');

    if (current.value.completion && digest(value.completion) !== digest(current.value.completion)) throw new Error('Turn completion is immutable');

    if (value.completion && (value.receipt.state !== 'completed' || value.completion.head.head !== value.receipt.id)) throw new Error('Invalid turn completion');

    if (current.value.receipt.state === 'completed' && digest(value.receipt) !== digest(current.value.receipt)) throw new Error('Completed primary result is immutable');

    recoveryTransition(current.value.recovery, value.recovery);
    encodeRecord(value);
    const next = await this.records.replace(value.receipt.id, current.version, value);

    if (!next) throw new Error('Stale execution version; reload without replay');

    return next;
  }
}
