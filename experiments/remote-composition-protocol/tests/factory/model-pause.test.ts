import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { check } from '../../model/check.ts';
import { replayPause, assertLostIndependentProgress } from '../../model/pause-bridge.ts';
import { parseGraph, edgeCover } from '../../model/graph.ts';
import { createPauseSubject, pauseInitial, pauseComplete, type PauseState } from '../../model/pause-subject.ts';

const tool = process.env.MODEL_TOOL_ROOT;
const output = process.env.MODEL_PROOF ?? mkdtempSync(join(tmpdir(), 'pause-proof-'));

test('negative oracle rejects unrelated mismatches and absent native wait evidence', { timeout: 60000 }, async () => {
  const subject = await createPauseSubject('global-pause');

  try {
    const before = await subject.perform('PauseA');
    const actual = await subject.perform('ProgressB');
    const facts = await subject.facts();

    assertLostIndependentProgress(before, actual, facts);

    // Each unrelated field must remain identical, not merely A paused / B blocked.
    for (const changed of [{ a: true }, { resumed: true }, { attempts: actual.attempts + 1 }]) {
      assert.throws(() => assertLostIndependentProgress(before, { ...actual, ...changed }, facts), /UnrelatedFieldsUnchanged/);
    }

    assert.throws(() => assertLostIndependentProgress(before, { ...actual, b: true }, facts), /BUnfinished/);
    assert.throws(() => assertLostIndependentProgress(before, { ...actual, progressed_while_paused: true }, facts), /NoIndependentProgress/);
    assert.throws(() => assertLostIndependentProgress(before, { ...actual, paused: false }, facts), /AStillPaused/);
    assert(facts.B);
    const missingWait = structuredClone(facts);

    missingWait.B!.run.awaiting = [];
    assert.throws(() => assertLostIndependentProgress(before, actual, missingWait), /IncorrectGlobalResumeWait/);
    const missingEvent = structuredClone(facts);

    missingEvent.B!.events = [];
    assert.throws(() => assertLostIndependentProgress(before, actual, missingEvent), /NativeWaitEvent/);
  } finally { await subject.close(); }
});

test('native model qualification retains original checks; every PauseRetry edge matches TanStack/PGlite, real global-pause fails', { timeout: 480000 }, async () => {
  assert(tool, 'MODEL_TOOL_ROOT required: do not silently skip native qualification');
  const summary = check(tool, join(output, 'checked'));

  assert.equal(summary.results.length, 7);
  const result = await replayPause(join(output, 'checked/pause-positive/graph/graph.dot'), join(output, 'pause-replay'));

  assert.equal(result.edgesCovered, result.graphEdges);
  assert.equal(result.negative.property, 'PauseGraphTransition:ProgressB');
  const graph = parseGraph<PauseState>(readFileSync(join(output, 'checked/pause-positive/graph/graph.dot'), 'utf8'), pauseInitial);

  assert(edgeCover(graph, pauseComplete, 12).every(trace => trace.length <= 12));
  assert.throws(() => edgeCover(graph, () => false, 12), /NoCompletionSuffix/);
  assert.throws(() => parseGraph<PauseState>(readFileSync(join(output, 'checked/pause-positive/graph/graph.dot'), 'utf8'), () => true), /UniqueInitialState/);
});
