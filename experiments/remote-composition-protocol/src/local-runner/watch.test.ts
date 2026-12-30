import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectProgress, projectRuns } from './projection.js';
import { cellWidth, clipCells, detailLines, navigate, reconcile, renderScreen, screenPatch, scrollLimit, stepTree, wrapCells, wrappedTree, type WatchState } from './progress-view.js';
import type { ProgressSnapshot } from './progress.js';

const now = Date.parse('2026-01-01T00:01:00Z');
const fixture = (changes: Partial<ProgressSnapshot> = {}): ProgressSnapshot => ({
  schema: 1, runId: 'run-a', workflowId: 'local-release', workflowVersion: 'v1', updatedAt: '2026-01-01T00:00:00Z',
  status: 'paused', done: ['prepare'], current: [], waiting: ['review'], failed: [],
  manifest: { id: 'local-release', version: 'v1', location: { file: 'workflow.ts', line: 1, column: 1 }, files: {}, warnings: ['unknown helper'], operations: [
    { kind: 'step', id: 'prepare', file: 'workflow.ts', line: 2, column: 1, scope: [] },
    { kind: 'waitForEvent', id: 'review', file: 'helper.ts', line: 3, column: 1, scope: ['helper'] },
    { kind: 'step', id: 'conditional', file: 'workflow.ts', line: 4, column: 1, scope: ['conditional: possible only'] },
    { kind: 'step', file: 'workflow.ts', line: 5, column: 1, scope: ['loop', 'dynamic'] },
  ] }, ...changes,
});

test('pure serializable projection separates evidence from possibilities, ages and human gate metadata', () => {
  const run = projectProgress(fixture({ evidence: [{ id: 'review', startedAt: now - 70000, humanGate: true, questionCount: 2 },
    { id: 'prepare', startedAt: 1, endedAt: 1201, attempts: 2 }] }), now);

  assert.equal(run.ageMs, 60000);
  assert.equal(run.stale, false);
  assert.equal(run.observed[1].elapsedMs, 10000); // Stops at capture, not wall clock.
  assert.equal(run.observed[0].elapsedMs, 1200);
  assert.equal(run.observed[0].attempts, 2);
  assert.equal(run.observed[1].source?.file, 'helper.ts');
  assert.equal(run.possible.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(run)), JSON.parse(JSON.stringify(projectProgress(fixture({ evidence: [
    { id: 'review', startedAt: now - 70000, humanGate: true, questionCount: 2 }, { id: 'prepare', startedAt: 1, endedAt: 1201, attempts: 2 },
  ] }), now))));
  const text = detailLines(run).join('\n');

  assert.match(text, /Waiting · silence is normal/);
  assert.match(text, /Human review gate · release · 2 questions/);
  assert.match(text, /Pending review inbox/);
  assert.match(text, /Agent activity: no evidence/);
  assert.match(text, /not a remaining count/);
});

test('conditional, repeated and duplicate source IDs are never matched from native IDs', () => {
  const snapshot = fixture({ done: ['conditional', 'repeat', 'duplicate'], waiting: [] });

  snapshot.manifest!.operations.push(
    { kind: 'step', id: 'repeat', file: 'a.ts', line: 1, column: 1, scope: ['loop'] },
    { kind: 'step', id: 'duplicate', file: 'a.ts', line: 2, column: 1, scope: [] },
    { kind: 'step', id: 'duplicate', file: 'a.ts', line: 3, column: 1, scope: [] });
  const run = projectProgress(snapshot, now);

  assert.ok(run.observed.every(item => item.source === undefined));
  assert.equal(run.possible.length, 7);
});

test('closed runs suppress possible/current/waiting; old snapshots and invalid timestamps remain readable', () => {
  for (const status of ['finished', 'errored', 'aborted']) {
    const run = projectProgress(fixture({ status, current: ['running'], failed: ['broken'] }), now);
    const text = detailLines(run).join('\n');

    assert.equal(run.possible.length, 0);
    assert.deepEqual(run.observed.map(item => item.state), ['done', 'failed']);
    assert.doesNotMatch(text, /Possible:|Current:|Waiting:|remaining count/);
  }

  const old = projectProgress(fixture({ manifest: null, updatedAt: 'invalid' }), now);

  assert.equal(old.ageMs, null);
  assert.equal(old.stale, false);
  assert.match(detailLines(old).join('\n'), /no preserved start manifest/);
  assert.equal(projectProgress(fixture({ updatedAt: '2027-01-01' }), now).ageMs, null);
});

test('open-first ordering and identity selection survive reorder; navigation switches and scrolls', () => {
  const snapshots = [fixture({ runId: 'closed', status: 'finished', updatedAt: '2026-01-01T00:01:00Z' }), fixture(), fixture({ runId: 'run-b' })];
  const runs = projectRuns(snapshots, now);
  let state: WatchState = { selected: 'run-a', pane: 'list', scroll: 0 };

  assert.equal(runs.at(-1)?.runId, 'closed');
  state = navigate(state, 'j', runs);
  assert.equal(state.selected, 'run-b');
  assert.equal(reconcile(state, [...runs].reverse()).selected, 'run-b');
  state = navigate(state, 'return', runs);
  state = navigate(state, 'down', runs);
  assert.equal(state.scroll, 1);
  assert.equal(state.selected, 'run-b');
  state = navigate(state, 'left', runs);
  assert.equal(state.pane, 'list');
  assert.equal(state.scroll, 0);
  assert.equal(reconcile(state, []).selected, undefined);
  assert.equal(navigate(state, 'up', []).selected, undefined);
});

test('flags and emoji keycaps occupy two cells and clip without splitting', () => {
  for (const emoji of ['🇺🇸', '🇯🇵', '1️⃣', '#️⃣', '*️⃣', '1\u20e3']) {
    assert.equal(cellWidth(emoji), 2, emoji);
    assert.equal(clipCells(emoji, 1), '', emoji);
    assert.equal(clipCells(emoji, 2), emoji);
    assert.equal(cellWidth(`${emoji}a`), 3);
    assert.equal(clipCells(`a${emoji}z`, 2), 'a');
    assert.equal(clipCells(`a${emoji}z`, 3), `a${emoji}`);
    assert.deepEqual(wrapCells(`${emoji}${emoji}`, 2), [emoji, emoji]);
  }
});

test('TTY tree wraps locations, scrolls wrapped rows, shows focus and early IDs', () => {
  const run = projectProgress(fixture({ runId: 'abcd1234-long-run-id' }), now);
  const tree = stepTree(run).map(row => row.text).join('\n');

  assert.match(tree, /├─ done · prepare/);
  assert.match(tree, /│  └─ step · workflow.ts:2:1/);
  assert.match(tree, /└─ waiting · review/);
  assert.match(tree, /helper.ts:3:1 \[helper\]/);

  for (const cells of [1, 2, 8, 24, 50]) {
    const lines = wrappedTree(run, cells);

    assert.ok(lines.every(row => cellWidth(row.text) <= cells));
    assert.ok(lines.length >= stepTree(run).length);
  }

  const narrow = wrappedTree(run, 19);

  assert.equal(scrollLimit(run, 20, 10), narrow.length - 6);
  assert.ok(scrollLimit(run, 20, 10) > scrollLimit(run, 80, 10));
  assert.equal(wrapCells('long/path/to/source.ts:123:1', 8).join(''), 'long/path/to/source.ts:123:1');
  const state: WatchState = { selected: run.runId, pane: 'list', scroll: 0 };
  const list = renderScreen([run], state, 24, 10);

  assert.match(list, /› abcd1234/);
  assert.match(list, /● RUNS/);
  assert.match(list.split('\r\n').at(-1)!, /^q:exit/);
  const wide = renderScreen([run], { ...state, pane: 'detail' }, 120, 15);
  const title = wide.split('\r\n')[1];

  assert.equal(title.indexOf('│'), wide.split('\r\n')[2].indexOf('│'));
  assert.match(title, /○ RUNS.*● DETAILS/);
  assert.match(renderScreen([run], state, 120, 15, true), /\x1b\[7m/);
  assert.match(renderScreen([run], state, 120, 15, true), /\x1b\[32m/);
});

test('old waits and terminal outcomes are not stale active; native approvals do not route to Clack', () => {
  for (const changes of [{ status: 'finished' }, { status: 'paused' }, { status: 'running', waiting: ['review'] }]) {
    const run = projectProgress(fixture(changes), now + 86400000);

    assert.equal(run.stale, false);
    assert.doesNotMatch(stepTree(run).map(row => row.text).join('\n'), /STALE ACTIVE/);
  }

  const active = projectProgress(fixture({ status: 'running', waiting: [], current: ['prepare'] }), now);

  assert.equal(active.stale, true);
  assert.match(detailLines(active).join('\n'), /liveness unknown/);
  const approval = projectProgress(fixture({ evidence: [{ id: 'review', humanGate: true }] }), now);

  assert.doesNotMatch(detailLines(approval).join('\n'), /Pending review inbox/);
  assert.doesNotMatch(stepTree(approval).map(row => row.text).join('\n'), /Pending review inbox/);
  assert.match(detailLines(approval).join('\n'), /owning approval interface/);
});

test('screen patches update only changed rows and clear tails without whole-screen clears', () => {
  assert.equal(screenPatch('same\r\nlong row', 'same\r\nshort'), '\x1b[2;1Hshort\x1b[K');
  assert.equal(screenPatch('same', 'same'), '');
  assert.equal(screenPatch('a\r\nb', 'a'), '\x1b[2;1H\x1b[K');
  assert.doesNotMatch(screenPatch('', 'a\r\nb'), /\x1b\[2J/);
});

test('cell-safe narrow/wide screens sanitize controls, keep footer and clip by grapheme', () => {
  const runs = projectRuns([fixture({ runId: '\x1b]0;attack\x07\u202e界👩‍💻e\u0301' })], now);
  const state: WatchState = { selected: runs[0].runId, pane: 'detail', scroll: 999 };

  assert.equal(clipCells('界👩‍💻e\u0301', 4), '界👩‍💻');
  assert.equal(clipCells('e\u0301', 1), 'e\u0301');

  for (const columns of [1, 8, 20, 40, 80, 120]) {
    for (const rows of [1, 3, 10, 24]) {
      const view = renderScreen(runs, state, columns, rows);
      const lines = view.split('\r\n');

      assert.ok(lines.length <= rows);
      assert.ok(lines.every(line => cellWidth(line) <= Math.max(1, columns - 1)));
      assert.doesNotMatch(view, /[\x1b\x07\u202e]/);

      if (columns >= 40) assert.match(lines.at(-1)!, /q:exit|q\/Ctrl-C/);
    }
  }

  assert.doesNotMatch(renderScreen(runs, state, 100, 24, false), /\x1b/);
  assert.match(renderScreen(runs, state, 100, 24, true), /\x1b\[36m/);
});
