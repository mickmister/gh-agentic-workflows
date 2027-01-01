/** Native sweep wraps run results in recovered/scheduled/timers arrays. */
export function workflowFailed(result: unknown): boolean {
  if (!result || typeof result !== 'object') return false;

  const outcome = result as { kind?: string; run?: { status?: string }; recovered?: unknown[]; scheduled?: unknown[]; timers?: unknown[] };

  return ['failed', 'errored', 'aborted', 'version-mismatch'].includes(outcome.kind ?? '') ||
    ['errored', 'aborted'].includes(outcome.run?.status ?? '') ||
    [outcome.recovered, outcome.scheduled, outcome.timers].some(items => items?.some(workflowFailed));
}
