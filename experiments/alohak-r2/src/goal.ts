import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';

const id = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const text = z.string().min(1);
const counter = z.number().int().nonnegative().safe();
const positive = counter.refine(n => n > 0);
const execution = z.strictObject({ generation: positive, revision: positive, scope: text });

export const qualifiedReference = z.strictObject({
  goal: id, child: id, source: text, generation: positive, revision: positive, scope: text, goalScope: text,
  reference: z.strictObject({ key: text, version: text, digest: z.string().regex(/^[a-f0-9]{64}$/) }),
});
export type QualifiedReference = z.infer<typeof qualifiedReference>;
const child = z.strictObject({ id, scope: text, execution: execution.nullable(), result: qualifiedReference.nullable() });
const document = z.strictObject({
  format: z.literal(1), goal: id, source: text, scope: text,
  revision: positive, wake: positive, handled: counter, covered: counter,
  children: z.array(child).min(1),
  accepted: z.strictObject({ version: text, revision: positive, wake: positive, covered: counter }).nullable(),
});

export type Goal = z.infer<typeof document>;
export interface Observation { readonly version: string; readonly state: Goal }
export type Outcome = { kind: 'written' | 'observed' | 'duplicate' | 'conflict' | 'unknown' };
const equal = isDeepStrictEqual;
const count = (g: Goal) => g.children.filter(c => c.result !== null).length;

function validate(raw: unknown): Goal {
  const g = document.parse(raw);

  if (new Set(g.children.map(c => c.id)).size !== g.children.length || g.wake !== 1 + count(g) ||
      g.handled > g.wake || g.covered > count(g) || (g.wake === g.handled && g.covered !== count(g))) throw Error('Invalid goal invariants');

  for (const c of g.children) {
    const e = c.execution, r = c.result;

    if (e && (e.generation !== e.revision || e.revision > g.revision || e.scope !== c.scope)) throw Error('Invalid execution');

    if (r && (!e || r.goal !== g.goal || r.child !== c.id || r.source !== g.source ||
        r.generation !== e.generation || r.revision !== e.revision || r.scope !== e.scope || r.goalScope !== g.scope)) throw Error('Invalid retained result');
  }

  if (g.accepted && (g.accepted.revision !== g.revision - 1 || g.accepted.wake !== g.handled || g.accepted.covered !== g.covered)) throw Error('Invalid pass receipt');

  if (!g.accepted && (g.revision !== 1 || g.handled !== 0 || g.covered !== 0)) throw Error('Missing pass receipt');

  return g;
}

/** One application-owned key, deliberately outside the adapter workflow namespace.
 * Host supplies already-qualified immutable references; no result fetching or qualification.
 * Each operation sends at most one PUT. Unknown outcomes require readback, not retry loops.
 */
export class SingleGoal {
  private readonly client: S3Client;
  private readonly key: string;
  private readonly observations = new WeakMap<Observation, { version: string; state: Goal }>();

  constructor(endpoint: string, private readonly bucket: string, prefix: string, private readonly goal: string) {
    const url = new URL(endpoint);

    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw Error('Offline loopback only');

    if (!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\/$/.test(prefix)) throw Error('Invalid host-owned prefix');

    id.parse(goal);
    this.key = `${prefix}application-goals/${goal}.json`;
    this.client = new S3Client({ endpoint: url.origin, region: 'auto', forcePathStyle: true, maxAttempts: 1,
      followRegionRedirects: false, credentials: { accessKeyId: 'LOCAL_ONLY', secretAccessKey: 'LOCAL_ONLY' } });
  }

  close() { this.client.destroy(); }

  async read(): Promise<Observation | null> {
    try {
      const response = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.key }));
      const state = validate(JSON.parse(await response.Body!.transformToString()));

      if (!response.ETag || state.goal !== this.goal) throw Error('Invalid goal identity/version');

      const observation = { version: response.ETag, state: structuredClone(state) };

      // A caller cannot manufacture a pass or mutate the state used by a transition.
      this.observations.set(observation, { version: response.ETag, state });

      return observation;
    } catch (error) {
      if (status(error) === 404) return null;

      throw error;
    }
  }

  private captured(observation: Observation) {
    const captured = this.observations.get(observation);

    if (!captured) throw Error('Foreign or consumed observation');

    this.observations.delete(observation);

    return { version: captured.version, state: structuredClone(captured.state) };
  }

  private async commit(version: string | null, raw: Goal, retained: (g: Goal) => boolean = g => equal(g, raw)): Promise<Outcome> {
    const state = validate(raw);
    const body = JSON.stringify(state);

    try {
      await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: this.key, Body: body, ContentType: 'application/json',
        ...(version === null ? { IfNoneMatch: '*' } : { IfMatch: version }) }));

      return { kind: 'written' };
    } catch (error) {
      // A definitive rejection remains conflict even if reconciliation is unavailable.
      // Readback may still prove a previously retained publication; never resend here.
      const unresolved = status(error) === 412 ? 'conflict' : 'unknown';

      try {
        const after = await this.read();

        if (after && retained(after.state)) return { kind: 'observed' };
      } catch { return { kind: unresolved }; }

      return { kind: unresolved };
    }
  }

  create(source: string, scope: string, children: Array<{ id: string; scope: string }>): Promise<Outcome> {
    return this.commit(null, { format: 1, goal: this.goal, source, scope, revision: 1, wake: 1, handled: 0, covered: 0,
      accepted: null, children: children.map(c => ({ ...c, execution: null, result: null })) });
  }

  /** MarkAttempted / AdvanceExecution. Only an unfinished child can advance to current revision. */
  attempt(observation: Observation, childId: string): Promise<Outcome> {
    const { version, state } = this.captured(observation);
    const c = state.children.find(c => c.id === childId);

    if (!c || c.result) throw Error('Unknown or completed child');

    if (c.execution?.generation === state.revision) return Promise.resolve({ kind: 'duplicate' });

    c.execution = { generation: state.revision, revision: state.revision, scope: c.scope };

    return this.commit(version, state);
  }

  /** ReadQualified -> PublishQualified: the result and wake share exactly one CAS. */
  publish(observation: Observation, raw: QualifiedReference): Promise<Outcome> {
    const result = qualifiedReference.parse(raw);
    const { version, state } = this.captured(observation);
    const c = state.children.find(c => c.id === result.child);
    const e = c?.execution;

    if (!c || !e || result.goal !== state.goal || result.source !== state.source || result.scope !== e.scope || result.goalScope !== state.scope ||
        result.generation !== e.generation || result.revision !== e.revision) throw Error('Stale or foreign qualified reference');

    if (c.result) {
      if (!equal(c.result, result)) throw Error('Conflicting qualified reference');

      return Promise.resolve({ kind: 'duplicate' });
    }

    c.result = result;
    state.wake += 1;

    return this.commit(version, state, g => g.goal === state.goal && g.source === state.source && g.scope === state.scope &&
      equal(g.children.find(c => c.id === result.child)?.result, result));
  }

  /** OpenPass is read(); Accept conditionally handles only that exact version/wake. */
  accept(observation: Observation): Promise<Outcome> {
    const { version, state } = this.captured(observation);

    if (state.wake <= state.handled) throw Error('No wake due');

    // Bind receipt to the privately captured ETag, never the caller-editable view.
    state.accepted = { version, revision: state.revision, wake: state.wake, covered: count(state) };
    state.revision += 1;
    state.handled = state.wake;
    state.covered = count(state);

    return this.commit(version, state, g => g.goal === state.goal && g.source === state.source && g.scope === state.scope && equal(g.accepted, state.accepted));
  }
}

function status(error: unknown): number | undefined {
  return (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
}
