import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from './check.ts';
import { parseGraph, edgeCover } from './graph.ts';
import { createPauseSubject, pauseInitial, pauseComplete, pauseActions, type PauseState } from './pause-subject.ts';

// A mismatch alone is not evidence of this defect. Require the exact unchanged
// pre-state AND corroboration from the actual native execution and event history.
export function assertLostIndependentProgress(before: PauseState, actual: PauseState,
  facts: Awaited<ReturnType<Awaited<ReturnType<typeof createPauseSubject>>['facts']>>) {
  assert.equal(before.paused, true, 'NegativePrecondition:APaused');
  assert.equal(before.b, false, 'NegativePrecondition:BUnfinished');
  assert.equal(before.progressed_while_paused, false, 'NegativePrecondition:NoPriorProgress');
  assert.equal(actual.b, false, 'NegativeOracle:BUnfinished');
  assert.equal(actual.progressed_while_paused, false, 'NegativeOracle:NoIndependentProgress');
  assert.equal(actual.paused, true, 'NegativeOracle:AStillPaused');
  assert.deepEqual(actual, before, 'NegativeOracle:UnrelatedFieldsUnchanged');
  assert.equal(facts.A?.run.status, 'paused', 'NegativeOracle:NativeAPaused');
  assert.equal(facts.B?.run.status, 'paused', 'NegativeOracle:NativeBPaused');
  const wait = facts.B?.run.awaiting?.find(w => w.type === 'signal' && w.signalName === 'incorrect-global-resume');

  assert(wait?.stepId, 'NegativeOracle:IncorrectGlobalResumeWait');
  assert(facts.B?.events.some(e => e.event.type === 'SIGNAL_AWAITED' &&
    e.event.name === 'incorrect-global-resume' && e.event.stepId === wait.stepId), 'NegativeOracle:NativeWaitEvent');
}

export async function replayPause(graphPath: string, output: string) {
  const graph = parseGraph<PauseState>(readFileSync(graphPath, 'utf8'), pauseInitial);
  const traces = edgeCover(graph, pauseComplete, 12);
  const covered = new Set<string>();
  const exercised = new Set<string>();
  const records: unknown[] = [];

  mkdirSync(output, { recursive: true });

  async function replay(trace: typeof traces[number], index: number, mutation: boolean) {
    const subject = await createPauseSubject(mutation ? 'global-pause' : 'none');

    try {
      assert.deepEqual(await subject.snapshot(), graph.states.get(graph.root), 'PauseInitialState');
      let current = graph.root;

      for (const edge of trace) {
        assert.equal(edge.from, current, 'PauseCausalContinuity');
        const actual = await subject.perform(edge.action);

        records.push({ mutation, index, edge, actual });

        try { assert.deepEqual(actual, graph.states.get(edge.to), `PauseGraphTransition:${edge.action}`); }
        catch (error) {
          if (mutation && edge.action === 'ProgressB' && graph.states.get(edge.from)!.paused) {
            assertLostIndependentProgress(graph.states.get(edge.from)!, actual, await subject.facts());

            return { rejected: true, property: 'PauseGraphTransition:ProgressB', index, oracle: 'unchanged-pre-state-and-native-incorrect-global-resume-wait' };
          }

          throw error;
        }

        current = edge.to;

        if (!mutation) { covered.add(`${edge.from}:${edge.action}:${edge.to}`); exercised.add(edge.action); }
      }

      assert(pauseComplete(graph.states.get(current)!), 'PauseTraceCompleted');
      assert(!mutation, 'ImplementationGlobalPauseMustFail');
    } finally {
      try { writeFileSync(join(output, `${mutation ? 'negative' : 'positive'}-${index}-native.json`), JSON.stringify(await subject.facts(), null, 2)); }
      finally { await subject.close(); }
    }
  }

  try {
    for (const [i, trace] of traces.entries()) await replay(trace, i, false);

    assert.equal(covered.size, graph.edges.length, 'EveryPauseNativeGraphEdgeExecuted');
    assert.deepEqual([...exercised].sort(), [...pauseActions].sort(), 'EveryPauseActionExecuted');
    const negativeIndex = traces.findIndex(trace => trace.some(e => e.action === 'ProgressB' && graph.states.get(e.from)!.paused));

    assert(negativeIndex >= 0, 'IndependentProgressEdgeRequired');
    const negative = await replay(traces[negativeIndex], negativeIndex, true);

    assert(negative?.rejected, 'ImplementationNegativeControlRequired');
    const result = { scope: 'bounded sequential native human-decision retry replay', states: graph.states.size, graphEdges: graph.edges.length, edgesCovered: covered.size, traces: traces.length, exercised: [...exercised], negative,
      graphSha256: digest(graphPath), subjectSha256: digest(new URL('./pause-subject.ts', import.meta.url).pathname) };

    writeFileSync(join(output, 'result.json'), JSON.stringify(result, null, 2));

    return result;
  } finally { writeFileSync(join(output, 'replay.jsonl'), records.map(r => JSON.stringify(r)).join('\n') + '\n'); }
}
