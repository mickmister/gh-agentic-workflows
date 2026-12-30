// Strict parser for this pinned release's small DOT graph; fail closed on drift.
import assert from 'node:assert/strict';

export type State = { admitted: boolean; terminal: boolean[]; retained: boolean[]; consumed: boolean[]; paused: boolean; finished: boolean; attempts: number; effects: number };
export type Edge = { from: string; to: string; action: string };

export function parseGraph<S = State>(dot: string, initial: (state: S) => boolean = (s: any) => !s.admitted) {
  const states = new Map<string, S>(); const edges: Edge[] = [];

  for (const m of dot.matchAll(/^  "([^"\n]+)" \[label="yield\nActions: \d+, Forks: \d+\nState: (\{[^\n]+\})\n"[^\n]*\];/gm)) {
    assert(!states.has(m[1]), 'DuplicateGraphNode');
    states.set(m[1], JSON.parse(m[2].replaceAll('\\"', '"')));
  }

  for (const m of dot.matchAll(/^  "([^"\n]+)" -> "([^"\n]+)" \[label="([^"\n]+)"[^\n]*\];/gm)) edges.push({ from: m[1], to: m[2], action: m[3] });
  assert(states.size >= 5 && edges.length >= 5, 'NonvacuousNativeGraph');
  assert.equal((dot.match(/State: /g) ?? []).length, states.size, 'UnparsedNativeNode');
  assert.equal((dot.match(/ -> /g) ?? []).length, edges.length, 'UnparsedNativeEdge');
  for (const e of edges) assert(states.has(e.from) && states.has(e.to), 'DanglingNativeEdge');
  const roots = [...states].filter(([, s]) => initial(s)).map(([id]) => id);

  assert.equal(roots.length, 1, 'UniqueInitialState');

  return { states, edges, root: roots[0] };
}

// BFS shortest prefixes to EACH edge, then a shortest suffix to completion.
// Generated from actual edges, not a handwritten list of scenario traces.
export function edgeCover<S = State>(graph: { states: Map<string, S>; edges: Edge[]; root: string }, complete: (state: S) => boolean = (s: any) => s.finished, bound = 14) {
  const paths = new Map<string, Edge[]>([[graph.root, []]]); const queue = [graph.root];

  for (let i = 0; i < queue.length; i++) for (const e of graph.edges.filter(e => e.from === queue[i])) if (!paths.has(e.to)) {
    paths.set(e.to, [...paths.get(e.from)!, e]); queue.push(e.to);
  }

  assert.equal(paths.size, graph.states.size, 'AllGraphNodesReachable');

  function suffix(start: string) {
    const q: { id: string; path: Edge[] }[] = [{ id: start, path: [] }]; const seen = new Set([start]);

    for (let i = 0; i < q.length; i++) {
      const v = q[i];

      if (complete(graph.states.get(v.id)!)) return v.path;

      for (const e of graph.edges.filter(e => e.from === v.id)) if (!seen.has(e.to)) { seen.add(e.to); q.push({ id: e.to, path: [...v.path, e] }); }
    }

    throw Error(`NoCompletionSuffix:${start}`);
  }

  const unique = new Map<string, Edge[]>();

  for (const e of graph.edges) {
    const path = [...paths.get(e.from)!, e, ...suffix(e.to)];

    assert(path.length <= bound, 'ModelActionBound'); unique.set(path.map(e => `${e.from}:${e.action}:${e.to}`).join('|'), path);
  }

  return [...unique.values()];
}

export function project(snapshot: any): State {
  const ids = ['A', 'B'];

  for (const k of ['admittedChildIds', 'terminalChildIds', 'retainedResultIds', 'consumedResultIds']) {
    assert(Array.isArray(snapshot[k]) && snapshot[k].every((id: unknown) => ids.includes(String(id))), `SnapshotSchema:${k}`);
    assert.equal(new Set(snapshot[k]).size, snapshot[k].length, `NoDuplicateIds:${k}`);
  }

  assert(snapshot.admittedChildIds.length === 0 || snapshot.admittedChildIds.length === 2, 'AtomicCoarseAdmission');
  for (const k of ['parentPaused', 'parentFinished']) assert.equal(typeof snapshot[k], 'boolean', `SnapshotSchema:${k}`);
  for (const k of ['notificationAttempts', 'notificationEffectCount']) assert(Number.isSafeInteger(snapshot[k]) && snapshot[k] >= 0, `SnapshotSchema:${k}`);
  assert(Array.isArray(snapshot.terminalChildren) && snapshot.terminalChildren.every((x: any) => ids.includes(x.id) && x.status === 'ok'), 'SelectedSuccessScenario');

  return { admitted: snapshot.admittedChildIds.length === 2, terminal: ids.map(id => snapshot.terminalChildIds.includes(id)), retained: ids.map(id => snapshot.retainedResultIds.includes(id)), consumed: ids.map(id => snapshot.consumedResultIds.includes(id)), paused: snapshot.parentPaused, finished: snapshot.parentFinished, attempts: snapshot.notificationAttempts, effects: snapshot.notificationEffectCount };
}
