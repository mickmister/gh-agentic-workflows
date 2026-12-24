import { AdmissionAuthority, type Admission } from '../../workflow-tools/src/admission.ts';

/** A time bound stops waiting, not necessarily the underlying operation. Callers
 * must mark uncertainty and destroy owned transports, never call a race a drain. */
export async function bounded<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  const stopped = new Promise<never>((_ok, reject) => {
    abort = () => reject(signal.reason ?? Error('Operation budget exhausted'));
    signal.addEventListener('abort', abort, { once: true });

    if (signal.aborted) abort();
  });

  try { return await Promise.race([work, stopped]); }
  finally { signal.removeEventListener('abort', abort); }
}

export type HostFact = NonNullable<Admission['hostLifecycle']>;

/** One conditional observation write. Conflict or lost acknowledgement is
 * unresolved; never retry an uncertain write or acquire/adopt an execution. */
export async function retainHostFact(authority: AdmissionAuthority, id: string, fact: HostFact, signal: AbortSignal) {
  const current = await bounded(authority.records.read(id), signal);

  if (!current) throw Error('Missing attempted execution; reconciliation required');

  return bounded(authority.update(current, { hostLifecycle: fact }), signal);
}

export function evidenceObservation(value: Admission) {
  return value.hostLifecycle ?? { stage: 'unresolved', execution: 'unknown', retention: 'unknown',
    objects: 0, bytes: 0, reason: 'No durable host observation; reconcile without replay' };
}

export function requireAdmissionBudget(expirations: readonly Date[], now: number, budgetMs: number) {
  if (!Number.isSafeInteger(budgetMs) || budgetMs <= 0 || expirations.some(expiry => !Number.isFinite(+expiry) || +expiry <= now + budgetMs))
    throw Error('Host credential lifetime insufficient for bootstrap, execution and retention; no admission');
}
