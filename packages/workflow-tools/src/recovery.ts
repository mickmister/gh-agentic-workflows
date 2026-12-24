import { z } from 'zod';
import { AdmissionAuthority, digest, hash, type Versioned } from './admission.ts';

const entry = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('directory'), path: z.string(), mode: z.number().int().min(0).max(0o777) }),
  z.strictObject({ kind: z.literal('file'), path: z.string(), mode: z.number().int().min(0).max(0o777), data: z.string() }),
]);

export const checkpointLimit = 24_000_000;
const checkpoint = z.strictObject({
  version: z.literal(1), execution: hash, intentDigest: hash,
  owner: z.string().uuid(), fence: z.number().int().positive().safe(),
  occurrence: z.string().min(1).max(1000), contextDigest: hash,
  // All mutable state is one generation, not independently sampled components.
  session: z.string().min(1).max(1000), sessionPath: z.string(), enginePath: z.string(), environmentDigest: hash,
  roots: z.array(z.string()).min(1).max(32),
  entries: z.array(entry).min(1).max(8192),
  // Facts only: an interrupted opaque command is not automatically replayable.
  unresolvedEffects: z.array(z.string().min(1).max(1000)).max(256),
  nonRestorable: z.array(z.string().min(1).max(1000)).max(256),
});

export type Checkpoint = z.infer<typeof checkpoint>;
export const checkpointRoots = ['workspace', 'native', 'engine', 'definition', 'results', 'effects', 'environment'] as const;
export interface CheckpointObjects {
  readCheckpoint(execution: string, sha256: string): Promise<Checkpoint | null>;
  writeCheckpoint(value: Checkpoint): Promise<void>;
}

function safePath(path: string) {
  // oxlint-disable-next-line no-control-regex -- Checkpoint paths must reject control bytes.
  if (!path || path.length > 2000 || path.split('/').some(p => !p || p === '.' || p === '..' || p === '.git' || /[\\\x00-\x1f]/.test(p))) throw new Error('Unsafe checkpoint path');
}

export function decodeCheckpoint(body: string): Checkpoint {
  if (Buffer.byteLength(body) > checkpointLimit) throw new Error('Checkpoint exceeds bound');

  const value = checkpoint.parse(JSON.parse(body));
  const paths = new Map<string, Checkpoint['entries'][number]>();

  for (const root of value.roots) { safePath(root);

    if (root.includes('/')) throw new Error('Checkpoint roots must be single components'); }

  if (new Set(value.roots).size !== value.roots.length) throw new Error('Duplicate checkpoint root');

  if (checkpointRoots.some(root => !value.roots.includes(root))) throw new Error('Incomplete checkpoint coverage');

  for (const item of value.entries) {
    safePath(item.path);

    if (!value.roots.includes(item.path.split('/')[0]) || paths.has(item.path)) throw new Error('Duplicate or foreign checkpoint entry');

    if (item.kind === 'file' && Buffer.from(item.data, 'base64').toString('base64') !== item.data) throw new Error('Invalid checkpoint bytes');

    paths.set(item.path, item);
  }

  for (const root of value.roots) if (paths.get(root)?.kind !== 'directory') throw new Error('Missing checkpoint root');

  for (const item of value.entries) {
    const parent = item.path.slice(0, item.path.lastIndexOf('/'));

    if (item.path.includes('/') && paths.get(parent)?.kind !== 'directory') throw new Error('Missing checkpoint parent');
  }

  for (const [path, root] of [[value.sessionPath, 'native'], [value.enginePath, 'engine']]) {
    safePath(path);

    if (!path.startsWith(root + '/') || paths.get(path)?.kind !== 'file') throw new Error('Missing exact native session/engine state');
  }

  return value;
}

export function encodeCheckpoint(value: Checkpoint) {
  const body = JSON.stringify(value);

  decodeCheckpoint(body);

  return body;
}

export function verifyCheckpoint(value: Checkpoint, current: Versioned) {
  const state = current.value.recovery;

  decodeCheckpoint(encodeCheckpoint(value));

  if (!state || value.execution !== current.value.receipt.id || value.intentDigest !== current.value.digest
    || value.owner !== state.owner || value.fence !== state.fence || value.occurrence !== state.occurrence
    || value.contextDigest !== state.contextDigest || value.environmentDigest !== state.environmentDigest) throw new Error('Checkpoint generation/context mismatch');
}

/** Trusted-host capability boundary, not a scheduler. The host must stop/join its
 * writer and close/drain tool admission BEFORE quiesce. The evidence digest pins
 * that host observation; timeout or lease expiry is never proof of termination. */
export class RecoveryAuthority {
  readonly authority: AdmissionAuthority;
  readonly objects: CheckpointObjects;
  private now: () => number;
  private observedAt = 0;
  constructor(authority: AdmissionAuthority, objects: CheckpointObjects, now = Date.now) {
    this.authority = authority; this.objects = objects; this.now = now;
  }
  private eligible(current: Versioned) {
    const state = current.value.recovery, now = this.now();

    if (!Number.isSafeInteger(now) || now < 0 || !state || now >= state.deadline || current.value.cancellationRequested
      || ['completed', 'failed', 'canceled'].includes(current.value.receipt.state)) throw new Error('Recovery canceled, terminal or expired');

    if (now < Math.max(this.observedAt, state.observedAt)) throw new Error('Recovery clock moved backward');

    this.observedAt = now;

    return { ...state, observedAt: now };
  }
  private owned(current: Versioned, owner: string, fence: number) {
    const state = this.eligible(current);

    if (state.owner !== owner || state.fence !== fence) throw new Error('Stale recovery owner/fence');

    return state;
  }
  async assertActive(execution: string, owner: string, fence: number) {
    const current = await this.authority.records.read(execution);

    if (!current) throw new Error('Missing recovery owner');

    const state = this.owned(current, owner, fence);

    if (state.state !== 'active') throw new Error('Recovery tools are quiesced');

    return current;
  }
  async begin(current: Versioned, input: { owner: string; occurrence: string; contextDigest: string; environmentDigest: string; deadline: number }) {
    if (current.value.recovery || current.value.phase !== 'acknowledged') throw new Error('Recovery already initialized or execution unacknowledged');

    const candidate = { ...current, value: { ...current.value, recovery: { ...input, observedAt: this.now(), fence: 1, continuations: 0, state: 'active' as const } } };

    return this.authority.update(current, { recovery: this.eligible(candidate) });
  }
  async quiesce(current: Versioned, owner: string, fence: number, stoppedEvidence: string) {
    const state = this.owned(current, owner, fence);

    hash.parse(stoppedEvidence);

    if (state.state !== 'active') throw new Error('Expected active recovery owner');

    return this.authority.update(current, { recovery: { ...state, state: 'quiesced', stoppedEvidence } });
  }
  async publish(current: Versioned, owner: string, fence: number, value: Checkpoint) {
    const state = this.owned(current, owner, fence);

    if (state.state !== 'quiesced' || !state.stoppedEvidence) throw new Error('Checkpoint requires a stopped owner');

    verifyCheckpoint(value, current);
    await this.objects.writeCheckpoint(value);
    const retained = await this.objects.readCheckpoint(value.execution, digest(value));

    if (!retained || digest(retained) !== digest(value)) throw new Error('Checkpoint readback mismatch');

    const final = this.owned(current, owner, fence); // Recheck clock after I/O; CAS checks ownership/cancellation.

    return this.authority.update(current, { recovery: { ...final, state: 'checkpointed', checkpoint: digest(value) } });
  }
  async claim(current: Versioned, owner: string) {
    z.string().uuid().parse(owner);
    const state = this.eligible(current);

    if (state.state !== 'checkpointed' || !state.checkpoint || !state.stoppedEvidence || state.owner === owner || state.continuations >= 2) throw new Error('No eligible released checkpoint');

    const value = await this.objects.readCheckpoint(current.value.receipt.id, state.checkpoint);

    if (!value || digest(value) !== state.checkpoint) throw new Error('Missing/corrupt checkpoint');

    verifyCheckpoint(value, current);

    if (value.unresolvedEffects.length || value.nonRestorable.length) throw new Error('Checkpoint requires effect/process reconciliation');

    const text = (path: string) => Buffer.from((value.entries.find(item => item.path === path) as { data: string }).data, 'base64').toString('utf8');

    // Native support is checked, not invented by changing RUNNING to FAILED.
    if (!['paused', 'failed'].includes(JSON.parse(text(value.enginePath)).status)) throw new Error('Native engine state is not resumable');

    const session = text(value.sessionPath);

    if (!session.endsWith('\n')) throw new Error('Incomplete native session');

    const rows = session.trimEnd().split('\n').map(line => JSON.parse(line));

    if (rows[0]?.type !== 'session' || rows[0]?.id !== value.session || rows.filter(row => row.type === 'session').length !== 1) throw new Error('Native session identity mismatch');

    const final = this.eligible(current);
    const next = await this.authority.update(current, { recovery: { ...final, owner, fence: state.fence + 1,
      continuations: state.continuations + 1, state: 'active' } });

    return { current: next, checkpoint: value };
  }
}
