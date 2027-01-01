import type { ProgressSnapshot } from './progress.js';
import type { SourceOperation } from './manifest.js';

export const isClosed = (status: string) => ['finished', 'errored', 'aborted'].includes(status);
export interface ObservedOperation {
  id: string;
  state: 'done' | 'current' | 'waiting' | 'failed';
  source?: SourceOperation;
  elapsedMs?: number;
  attempts?: number;
  humanGate?: boolean;
  questionCount?: number;
}
export interface RunProgress {
  runId: string; workflowId: string; version?: string; status: string; closed: boolean;
  updatedAt: string; ageMs: number | null; stale: boolean;
  observed: ObservedOperation[]; possible: SourceOperation[]; unknowns: string[];
  progress: { completed?: number; active: string[]; waiting: string[]; total?: number; remaining?: number; unfinished?: number; next: string[]; uncertainty?: string };
}

/** Pure JSON projection. No I/O, clock access, workflow evaluation or inferred totals. */
export function projectProgress(snapshot: ProgressSnapshot, now: number): RunProgress {
  const closed = isClosed(snapshot.status);
  const stamp = Date.parse(snapshot.updatedAt);
  const ageMs = Number.isFinite(stamp) && stamp <= now ? now - stamp : null;
  const sites = snapshot.manifest?.operations ?? [];
  const observed: ObservedOperation[] = [];

  for (const state of ['done', 'current', 'waiting', 'failed'] as const) {
    if (closed && (state === 'current' || state === 'waiting')) continue;

    for (const id of snapshot[state]) {
      const matches = sites.filter(site => site.id === id);
      const source = matches.length === 1 && !matches[0].scope.some(flag => /loop|dynamic|conditional|try\/catch/.test(flag)) ? matches[0] : undefined;
      const evidence = snapshot.evidence?.find(item => item.id === id);
      const end = evidence?.endedAt ?? stamp;
      const elapsedMs = evidence?.startedAt !== undefined && Number.isFinite(end) && end >= evidence.startedAt ? end - evidence.startedAt : undefined;

      observed.push({ id, state, source, elapsedMs, attempts: evidence?.attempts,
        humanGate: state === 'waiting' ? evidence?.humanGate : undefined,
        questionCount: state === 'waiting' ? evidence?.questionCount : undefined });
    }
  }

  const plan = snapshot.stepPlan;
  const all = (['done', 'current', 'waiting', 'failed'] as const).flatMap(state => snapshot[state]);
  const unique = new Set(all);
  const conflicting = unique.size !== all.length;
  const completed = snapshot.done.length;
  const active = [...new Set(snapshot.current)];
  const waiting = [...new Set(snapshot.waiting)];
  const inFlight = [...active, ...waiting];
  let uncertainty: string | undefined;
  const unknownCount = closed ? 'unfinished unknown.' : 'remaining unknown.';

  if (!plan) uncertainty = `No explicit ordered step plan; ${unknownCount}`;
  else if (!plan.length || new Set(plan).size !== plan.length || conflicting || snapshot.failed.length > 0 || all.some(id => !plan.includes(id))) uncertainty = `Duplicate, failed or contradictory plan/evidence; ${unknownCount}`;
  else {
    const prefix = plan.slice(0, completed);
    const pending = plan.slice(completed);

    if (prefix.some((id, index) => snapshot.done[index] !== id) || inFlight.length > 1 ||
        inFlight.some(id => id !== pending[0]) ||
        (snapshot.status === 'finished' && completed !== plan.length) ||
        (snapshot.status !== 'finished' && closed && completed === plan.length)) uncertainty = `Plan and observed order/outcome disagree; ${unknownCount}`;
  }

  const soundPlan = plan && !uncertainty ? plan : undefined;
  const progress = { completed: conflicting ? undefined : completed,
    active: closed ? [] : active, waiting: closed ? [] : waiting,
    total: soundPlan?.length, remaining: soundPlan && !closed ? soundPlan.length - completed : undefined,
    unfinished: soundPlan && closed ? soundPlan.length - completed : undefined,
    next: soundPlan && !closed && !waiting.length ? soundPlan.slice(completed).filter(id => !active.includes(id)).slice(0, 3) : [], uncertainty };

  return { runId: snapshot.runId, workflowId: snapshot.workflowId, version: snapshot.workflowVersion,
    status: snapshot.status, closed, updatedAt: snapshot.updatedAt, ageMs,
    stale: !closed && snapshot.status !== 'paused' && snapshot.waiting.length === 0 && (ageMs === null || ageMs > 10000),
    progress, observed, possible: closed || soundPlan ? [] : sites.filter(site => !observed.some(item => item.source === site)),
    unknowns: [...(!snapshot.manifest ? ['no preserved start manifest'] : snapshot.manifest.warnings),
      'Source is syntax-only; branches, helpers and dynamic scope may be incomplete.',
      ...(uncertainty ? [uncertainty] : []), 'Agent activity: no evidence captured.'] };
}

export function projectRuns(snapshots: ProgressSnapshot[], now: number): RunProgress[] {
  return snapshots.map(snapshot => projectProgress(snapshot, now)).sort((a, b) =>
    Number(a.closed) - Number(b.closed) || b.updatedAt.localeCompare(a.updatedAt) || a.runId.localeCompare(b.runId));
}
