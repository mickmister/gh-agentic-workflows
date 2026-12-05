/** Shared, dependency-free result protocol for Devframe and native Pi projections. */
export const agentResultInput = {
  type: 'object', additionalProperties: false, required: ['key', 'payload'],
  properties: {
    key: { type: 'string', pattern: '^[a-zA-Z0-9][\\w.-]{0,159}$' },
    payload: { type: 'object', additionalProperties: true },
  },
} as const;
export const agentResultDescription = 'Submit and seal the registered invocation result. Use one stable key. The host validates the workflow-owned payload and returns a durable receipt. An identical repeat returns that receipt; a changed sealed result conflicts. Submission ends permission to execute task effects.';

export type ResultBinding = {
  invocation: string; session: string; occurrence: string; contextDigest: string; schemaDigest: string;
};
export type ResultReceipt = ResultBinding & { id: string; payloadDigest: string };
export type SealedResult = { binding: ResultBinding; key: string; payload: unknown; receipt: ResultReceipt };
export class ResultValidationError extends Error {}
function check(value: unknown, message: string): asserts value {
  if (!value) throw new ResultValidationError(message);
}
function canonical(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  check(value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype, 'Result must be JSON');
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical((value as Record<string, unknown>)[key])).join(',') + '}';
}
export async function resultDigest(value: unknown) {
  const bytes = new TextEncoder().encode(canonical(value));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
}

/** One already-authorized owner. Storage must retain immutable writes and reconcile
 * uncertain acknowledgements. This queue is NOT distributed admission or fencing. */
export class AgentResult {
  private queue: Promise<unknown> = Promise.resolve();
  private sealed = false;
  private attempted?: SealedResult;
  readonly binding: ResultBinding;
  private store: {
    read(): Promise<unknown | undefined>; write(record: SealedResult): Promise<unknown>;
  };
  private validate: (payload: any) => unknown;
  private signal: AbortSignal;
  constructor(binding: ResultBinding, store: AgentResult['store'], validate: (payload: any) => unknown, signal: AbortSignal) {
    this.binding = structuredClone(binding); this.store = store; this.validate = validate; this.signal = signal;
  }
  get effectsDenied() { return this.sealed; }
  private serial<T>(action: () => Promise<T>): Promise<T> {
    const work = this.queue.then(action); this.queue = work.catch(() => {}); return work;
  }
  private async retained(): Promise<SealedResult | undefined> {
    const raw = await this.store.read();
    if (raw === undefined) return;
    this.sealed = true; // Corrupt/foreign records fail closed too.
    const record = raw as SealedResult;
    check(canonical(record.binding) === canonical(this.binding), 'Result binding conflict');
    const expected = await this.record(record.key, record.payload);
    check(canonical(record) === canonical(expected), 'Corrupt result receipt');
    return record;
  }
  private async record(key: string, payload: unknown): Promise<SealedResult> {
    check(typeof key === 'string' && /^[a-zA-Z0-9][\w.-]{0,159}$/.test(key), 'Invalid submission key');
    check(payload && typeof payload === 'object' && !Array.isArray(payload), 'Result payload must be an object');
    check(new TextEncoder().encode(canonical(payload)).length <= 120000, 'Result payload exceeds bound');
    try { await this.validate(structuredClone(payload)); }
    catch (error) { throw new ResultValidationError(error instanceof Error ? error.message : 'Invalid workflow result'); }
    const payloadDigest = await resultDigest(payload);
    const receipt = { ...this.binding, payloadDigest, id: await resultDigest({ binding: this.binding, key, payloadDigest }) };
    return { binding: structuredClone(this.binding), key, payload: structuredClone(payload), receipt };
  }
  read() { return this.serial(() => this.retained()); }
  submit(raw: unknown) {
    return this.serial(async () => {
      this.signal.throwIfAborted();
      check(raw && typeof raw === 'object' && Object.keys(raw).sort().join(',') === 'key,payload', 'Expected key and payload only');
      const { key, payload } = raw as { key: string; payload: unknown };
      const record = await this.record(key, payload), previous = await this.retained();
      if (previous) {
        check(canonical(previous) === canonical(record), 'Result already sealed with different intent');
        return { receipt: previous.receipt };
      }
      check(!this.attempted || canonical(this.attempted) === canonical(record), 'Uncertain submission intent cannot change');
      this.signal.throwIfAborted();
      // Deny task effects even if persistence succeeds but its acknowledgement is lost.
      this.sealed = true;
      this.attempted = record;
      await this.store.write(record);
      const saved = await this.retained();
      check(saved && canonical(saved) === canonical(record), 'Result persistence not verified');
      return { receipt: saved.receipt };
    });
  }
}
