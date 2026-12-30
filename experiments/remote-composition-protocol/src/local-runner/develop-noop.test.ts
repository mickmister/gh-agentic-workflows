import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { createDrizzlePostgresWorkflowStore } from '@tanstack/workflow-store-drizzle-postgres';
import { developmentStepPlan, runDevelopNoop } from './develop-noop.js';
import { beginProgress, captureProgress, observeStep, readProgress, renderProgress, type ProgressSnapshot } from './progress.js';
import { projectProgress } from './projection.js';
import { progressLines, renderScreen } from './progress-view.js';

const fixture = (): ProgressSnapshot => ({ schema: 1, runId: 'fixture', workflowId: 'loop', status: 'running',
  updatedAt: new Date().toISOString(), manifest: null, done: ['a-1'], current: ['a-2'], waiting: [], failed: [], stepPlan: ['a-1', 'a-2', 'end'] });

test('explicit loop plan counts active as remaining; uncertain evidence never invents totals', () => {
  const snapshot = fixture();
  const projected = projectProgress(snapshot, Date.now());

  assert.equal(projected.progress.total, 3);
  assert.equal(projected.progress.remaining, 2);
  assert.deepEqual(projected.progress.next, ['end']);

  for (const change of [
    { stepPlan: undefined }, { stepPlan: ['a-1', 'a-1'] }, { done: ['a-1', 'a-1'] },
    { done: ['end'] }, { current: ['missing'] }, { failed: ['a-2'] },
    { status: 'finished', current: [] },
  ]) {
    assert.equal(projectProgress({ ...snapshot, ...change }, Date.now()).progress.total, undefined);
  }

  const aborted = projectProgress({ ...snapshot, status: 'aborted', current: [] }, Date.now());

  assert.equal(aborted.progress.completed, 1);
  assert.equal(aborted.progress.remaining, undefined);
  assert.equal(aborted.progress.unfinished, 2);
  assert.deepEqual(aborted.progress.next, []);
  assert.equal(aborted.status, 'aborted');
});

test('ordered prefix must match exactly; conflicting or failed evidence cannot expand totals', () => {
  const base = { ...fixture(), stepPlan: ['a', 'b', 'c'], current: [] };

  for (const done of [['b', 'a'], ['b'], ['a', 'c']]) {
    const run = projectProgress({ ...base, done }, Date.now());

    assert.equal(run.progress.total, undefined);
    assert.equal(run.progress.remaining, undefined);
    assert.deepEqual(run.progress.next, []);
  }

  for (const change of [
    { done: ['a', 'a'] }, { done: ['a'], current: ['a'] },
    { done: ['a'], waiting: ['a'] }, { done: ['a'], failed: ['a'] },
  ]) {
    const run = projectProgress({ ...base, ...change }, Date.now());

    assert.equal(run.progress.completed, undefined);
    assert.equal(run.progress.total, undefined);
    assert.match(progressLines(run)[0], /^\? done/);
  }

  const failed = projectProgress({ ...base, done: ['a'], failed: ['b'] }, Date.now());

  assert.equal(failed.progress.completed, 1);
  assert.equal(failed.progress.total, undefined);
  assert.equal(failed.progress.remaining, undefined);
  assert.deepEqual(failed.progress.next, []);
});

test('closed runs show unfinished evidence, never remaining work or future IDs', () => {
  for (const status of ['finished', 'errored', 'aborted']) {
    const snapshot = { ...fixture(), status, current: [], done: status === 'finished' ? [...fixture().stepPlan!] : ['a-1'] };
    const run = projectProgress(snapshot, Date.now());
    const plain = renderProgress([snapshot]);

    assert.deepEqual(run.progress.next, []);
    assert.equal(run.progress.remaining, undefined);
    assert.match(progressLines(run).join('\n'), /unfinished/);
    assert.doesNotMatch(plain, /Next:|remaining \(incl active\)|Possible source/);
    assert.doesNotMatch(progressLines(run).join('\n'), /a-2|end/);

    for (const columns of [45, 120]) {
      const screen = renderScreen([run], { selected: run.runId, pane: 'detail', scroll: 1000 }, columns, 20);

      assert.match(screen.split('\r\n')[2], /unfinished/);
      assert.match(screen.split('\r\n')[3], new RegExp(`Outcome: ${status}`));
      assert.doesNotMatch(screen, /Next:/);
    }
  }
});

test('waiting is blocked, not active, in projection, once and pinned narrow summary', () => {
  const snapshot = { ...fixture(), current: [], waiting: ['a-2'], status: 'paused' };
  const run = projectProgress(snapshot, Date.now());

  assert.deepEqual(run.progress.active, []);
  assert.deepEqual(run.progress.waiting, ['a-2']);
  assert.equal(run.progress.remaining, 2);
  assert.deepEqual(run.progress.next, []);
  assert.match(renderProgress([snapshot]), /Waiting: a-2\nBlocked · awaiting resolution/);
  const screen = renderScreen([run], { selected: run.runId, pane: 'list', scroll: 1000 }, 45, 20);

  assert.match(screen.split('\r\n')[3], /Waiting: a-2/);
  assert.match(screen.split('\r\n')[4], /Blocked/);
  const unknown = projectProgress({ ...snapshot, stepPlan: undefined }, Date.now());

  assert.match(progressLines(unknown)[0], /0 active · remaining unknown/);
});

test('summary stays pinned above long scrolled lists in narrow, wide, list, detail and once', () => {
  const run = projectProgress(fixture(), Date.now());

  for (const columns of [45, 120]) {
    for (const pane of ['list', 'detail'] as const) {
      const screen = renderScreen([run], { selected: run.runId, pane, scroll: 1000 }, columns, 20);

      assert.match(screen.split('\r\n')[2], /1\/3 completed.*2 remaining/);
      assert.match(screen.split('\r\n')[3], /Current: a-2/);
      assert.match(screen.split('\r\n')[4], /Next: end/);
      assert.equal(screen.split('\r\n').length, 20);
    }
  }

  assert.match(renderProgress([fixture()]), /1\/3 completed · 2 remaining \(incl active\)/);
});

test('callback heartbeat refreshes long-step observation and never replaces durable completion', async () => {
  const home = await mkdtemp(join(tmpdir(), 'develop-heartbeat-'));
  const events: { event: Record<string, unknown> }[] = [];
  const store = { loadExecution: async () => ({ run: { workflowId: 'fixture', workflowVersion: 'v1', status: 'running' }, events }) };

  try {
    await beginProgress(home, 'heartbeat', 'fixture');
    await observeStep(home, store as never, 'heartbeat', 'long', async () => {
      const [first] = await readProgress(home, 'heartbeat');

      assert.deepEqual(first.current, ['long']);
      await new Promise(resolve => setTimeout(resolve, 4200));
      const [beat] = await readProgress(home, 'heartbeat');

      assert.ok(beat.updatedAt > first.updatedAt);
      events.push({ event: { type: 'STEP_FINISHED', stepId: 'long', ts: Date.now() } });
      await captureProgress(home, store as never, 'heartbeat');
      const [durable] = await readProgress(home, 'heartbeat');

      assert.deepEqual(durable.done, ['long']);
      assert.deepEqual(durable.current, []);
    });
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('real fast native PGlite execution: 14 steps, source preserved, callback observed, durable timings retained', async () => {
  const home = await mkdtemp(join(tmpdir(), 'develop-noop-'));
  const db = new PGlite();
  const store = createDrizzlePostgresWorkflowStore({ db: drizzle(db) });
  let sawActive = false;
  const polling = setInterval(() => {
    void readProgress(home, 'noop').then(([snapshot]) => { if (snapshot?.current.length) sawActive = true; });
  }, 5);

  try {
    await runDevelopNoop(store, home, 'noop', 20);
    const [snapshot] = await readProgress(home, 'noop');

    assert.equal(snapshot.status, 'finished');
    assert.deepEqual(snapshot.done, [...developmentStepPlan]);
    assert.equal(snapshot.done.length, 14);
    assert.equal(sawActive, true);
    assert.ok(snapshot.manifest?.files['develop-noop.ts']);
    assert.ok(snapshot.manifest?.operations.some(op => op.scope.some(flag => flag.includes('loop'))));
    assert.ok(snapshot.evidence?.every(item => item.startedAt !== undefined && item.endedAt! >= item.startedAt), JSON.stringify(snapshot.evidence));
    await captureProgress(home, store, 'noop');
    const [recaptured] = await readProgress(home, 'noop');

    assert.deepEqual(recaptured.evidence, snapshot.evidence);
    assert.equal(projectProgress(recaptured, Date.now()).progress.unfinished, 0);
    assert.equal(projectProgress(recaptured, Date.now()).progress.remaining, undefined);
    assert.doesNotMatch(renderProgress([snapshot]), /Possible source/);
    await assert.rejects(runDevelopNoop(store, home, 'noop', 1), /already exists/);
  } finally {
    clearInterval(polling);
    await db.close();
    await rm(home, { recursive: true, force: true });
  }
});
