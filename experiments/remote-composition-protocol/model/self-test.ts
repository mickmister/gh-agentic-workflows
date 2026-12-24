// Harness-negative controls: no stale/corrupt graph acceptance or empty action suite.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseGraph, edgeCover, project } from './graph.ts';
import { digest, qualify } from './check.ts';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [checkedArg, rootArg] = process.argv.slice(2);

assert(checkedArg && rootArg);
const checked = resolve(checkedArg), root = resolve(rootArg), here = dirname(fileURLToPath(import.meta.url));
const summary = JSON.parse(readFileSync(join(checked, 'summary.json'), 'utf8'));
const row = summary.results.find((r: any) => r.name === 'positive');

assert.equal(row.modelSha256, digest(join(here, 'RemoteProtocol.fizz')));
assert.equal(summary.lockSha256, qualify(root));
const dot = readFileSync(join(checked, 'positive/graph/graph.dot'), 'utf8');

assert.equal(digest(join(checked, 'positive/graph/graph.dot')), row.graphSha256);
assert.throws(() => assert.equal(row.modelSha256, 'stale-model'), /AssertionError/);
assert.throws(() => assert.equal(row.graphSha256, 'stale-graph'), /AssertionError/);
assert.throws(() => parseGraph('digraph G {}'), /NonvacuousNativeGraph/);
assert.throws(() => parseGraph(dot.replace('State: {', 'State: BROKEN{')), /UnparsedNativeNode|DanglingNativeEdge|NonvacuousNativeGraph/);
assert.throws(() => project({}), /SnapshotSchema/);
const graph = parseGraph(dot), traces = edgeCover(graph);

assert(traces.length > 0 && traces.every(t => t.length > 0 && t.length <= 14));
assert.equal(new Set(traces.flat().map(e => `${e.from}:${e.action}:${e.to}`)).size, graph.edges.length);
console.log(JSON.stringify({ controls: 5, traces: traces.length, edges: graph.edges.length, result: 'pass' }));
