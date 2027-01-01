import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { isDeepStrictEqual as equal } from 'node:util';
import { z } from 'zod';

const name = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const revision = z.number().int().positive().safe();
const task = z.strictObject({ task: name, taskRevision: name });
const unit = z.strictObject({ unit: name, tasks: z.array(task).min(1) });
const planSchema = z.array(unit).min(1).superRefine((units, context) => {
  const tasks = units.flatMap(u => u.tasks.map(t => t.task));

  if (new Set(units.map(u => u.unit)).size !== units.length || new Set(tasks).size !== tasks.length) {
    context.addIssue({ code: 'custom', message: 'Duplicate unit or task' });
  }
});

export type ReservationPlan = z.infer<typeof planSchema>;
export const reservationIdentity = z.strictObject({
  format: z.literal(1), workspace: name, task: name, goal: name, unit: name, taskRevision: name,
});
export type ReservationIdentity = z.infer<typeof reservationIdentity>;
const goalSchema = z.strictObject({
  format: z.literal(1), workspace: name, goal: name, revision, plan: planSchema,
  published: z.strictObject({ version: z.string().min(1), revision, bindings: z.array(reservationIdentity) }).nullable(),
});

export type ReservationGoal = z.infer<typeof goalSchema>;
export interface ReservationObservation { readonly version: string; readonly state: ReservationGoal }
export type ReservationOutcome = { kind: 'confirmed' | 'absent' | 'conflict' | 'unknown' };
export type PublicationOutcome = { kind: 'written' | 'observed' | 'conflict' | 'unknown' | 'incomplete' };

function bindings(g: ReservationGoal): ReservationIdentity[] {
  return g.plan.flatMap(u => u.tasks.map(t => ({ format: 1 as const, workspace: g.workspace, goal: g.goal,
    unit: u.unit, task: t.task, taskRevision: t.taskRevision })));
}

function decodeGoal(raw: unknown): ReservationGoal {
  const g = goalSchema.parse(raw);

  if (g.published && (g.published.revision !== g.revision || !equal(g.published.bindings, bindings(g)))) throw Error('Invalid published plan');

  return g;
}

function status(error: unknown): number | undefined {
  return (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
}

const segment = (value: string) => Buffer.from(name.parse(value), 'utf8').toString('hex');

/** Offline application coordination only. No transfer, release, delete, list or dispatch API.
 * Prefix is a host-owned coordination domain shared by ALL competing goals.
 * Reservation keys exclude goal, unit, revision and plan version by design.
 */
export class ReservationStore {
  readonly #client: S3Client;
  readonly #observations = new WeakMap<ReservationObservation, { version: string; state: ReservationGoal }>();

  constructor(endpoint: string, private readonly bucket: string, private readonly prefix: string) {
    const url = new URL(endpoint);

    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw Error('Offline loopback only');

    if (!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\/$/.test(prefix)) throw Error('Invalid host-owned prefix');

    this.#client = new S3Client({ endpoint: url.origin, region: 'auto', forcePathStyle: true, maxAttempts: 1,
      followRegionRedirects: false, credentials: { accessKeyId: 'LOCAL_ONLY', secretAccessKey: 'LOCAL_ONLY' } });
  }

  close() { this.#client.destroy(); }
  private reservationKey(identity: ReservationIdentity): string {
    return `${this.prefix}application-reservations/${segment(identity.workspace)}/${segment(identity.task)}.json`;
  }
  private goalKey(workspace: string, goal: string): string {
    return `${this.prefix}application-reservation-goals/${segment(workspace)}/${segment(goal)}.json`;
  }
  private async get(key: string): Promise<{ version: string; value: unknown } | null> {
    try {
      const response = await this.#client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));

      if (!response.ETag) throw Error('Missing opaque version');

      return { version: response.ETag, value: JSON.parse(await response.Body!.transformToString()) };
    } catch (error) {
      if (status(error) === 404) return null;

      throw error;
    }
  }

  /** One create-only PUT. A 412 is never confirmation, even for identical bytes.
   * Recovery after an earlier attempt uses reconcile(), never a PUT retry loop.
   */
  async reserve(raw: ReservationIdentity): Promise<ReservationOutcome> {
    const identity = reservationIdentity.parse(raw);

    try {
      await this.#client.send(new PutObjectCommand({ Bucket: this.bucket, Key: this.reservationKey(identity),
        Body: JSON.stringify(identity), ContentType: 'application/json', IfNoneMatch: '*' }));

      return { kind: 'confirmed' };
    } catch (error) {
      if (status(error) === 412) return { kind: 'conflict' };

      const readback = await this.reconcile(identity);

      return readback.kind === 'absent' ? { kind: 'unknown' } : readback;
    }
  }

  /** Exact identity readback; no acquisition, mutation or publication authority. */
  async reconcile(raw: ReservationIdentity): Promise<ReservationOutcome> {
    const identity = reservationIdentity.parse(raw);

    try {
      const found = await this.get(this.reservationKey(identity));

      if (!found) return { kind: 'absent' };

      return { kind: equal(reservationIdentity.parse(found.value), identity) ? 'confirmed' : 'conflict' };
    } catch { return { kind: 'unknown' }; }
  }

  async readGoal(workspace: string, goal: string): Promise<ReservationObservation | null> {
    const found = await this.get(this.goalKey(workspace, goal));

    if (!found) return null;

    const state = decodeGoal(found.value);

    if (state.workspace !== workspace || state.goal !== goal) throw Error('Foreign goal identity');

    const observation = { version: found.version, state: structuredClone(state) };

    this.#observations.set(observation, { version: found.version, state });

    return observation;
  }

  private capture(observation: ReservationObservation) {
    const value = this.#observations.get(observation);

    if (!value) throw Error('Foreign or consumed goal observation');

    this.#observations.delete(observation);

    return structuredClone(value);
  }

  private async writeGoal(version: string | null, raw: ReservationGoal): Promise<PublicationOutcome> {
    const state = decodeGoal(raw);

    try {
      await this.#client.send(new PutObjectCommand({ Bucket: this.bucket, Key: this.goalKey(state.workspace, state.goal),
        Body: JSON.stringify(state), ContentType: 'application/json', ...(version === null ? { IfNoneMatch: '*' } : { IfMatch: version }) }));

      return { kind: 'written' };
    } catch (error) {
      // Rejection cannot grant publication authority. Lost response needs exact goal bytes.
      if (status(error) === 412) return { kind: 'conflict' };

      try {
        const after = await this.readGoal(state.workspace, state.goal);

        if (after && equal(after.state, state)) return { kind: 'observed' };
      } catch { /* Unavailable or invalid readback is not success. */ }

      return { kind: 'unknown' };
    }
  }

  createGoal(workspace: string, goal: string, plan: ReservationPlan): Promise<PublicationOutcome> {
    return this.writeGoal(null, { format: 1, workspace, goal, revision: 1, plan, published: null });
  }

  /** Model ChangePlan: CAS invalidates old goal snapshots; ownership is never released. */
  changePlan(observation: ReservationObservation, plan: ReservationPlan): Promise<PublicationOutcome> {
    const { version, state } = this.capture(observation);

    if (state.published) throw Error('Published plan is immutable');

    state.plan = planSchema.parse(plan);
    state.revision += 1;

    return this.writeGoal(version, state);
  }

  /** No confirmations argument: reread every required binding from the captured plan.
   * Immutability makes sequential reads safe; the goal CAS separately fences freshness.
   */
  async publishGoal(observation: ReservationObservation): Promise<PublicationOutcome> {
    const { version, state } = this.capture(observation);

    if (state.published) throw Error('Goal already published');

    const required = bindings(state);

    for (const identity of required) {
      const result = await this.reconcile(identity);

      if (result.kind === 'absent') return { kind: 'incomplete' };

      if (result.kind !== 'confirmed') return { kind: result.kind };
    }

    state.published = { version, revision: state.revision, bindings: required };

    return this.writeGoal(version, state);
  }
}
