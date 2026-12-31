import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { cases, checkGoal } from './check.js';

const root = process.env.MODEL_TOOL_ROOT;
const output = process.env.MODEL_PROOF;

assert(root && output, 'Set MODEL_TOOL_ROOT and private MODEL_PROOF; no implicit skip');

// These are causal counterexample oracles, not another transition implementation.
const oracles: Record<string, (states: any[]) => boolean> = {
  'split-result-wake': ss => ss.at(-1).result.some((r: number) => r > 0) && ss.at(-1).wake === 1,
  'stale-pass': ss => ss.some(s => s.passWake > 0 && s.wake > s.passWake && s.revision === 1)
    && ss.at(-1).handled === ss.at(-1).wake && ss.at(-1).covered < ss.at(-1).result.filter((r: number) => r > 0).length,
  'duplicate-wake': ss => ss.at(-1).duplicate && ss.at(-1).wake > 1 + ss.at(-1).result.filter((r: number) => r > 0).length,
  'unfenced-generation': ss => ss.some(s => s.reader === 0 && s.readGeneration === 1 && s.generation[0] === 2)
    && ss.at(-1).result[0] === 1 && ss.at(-1).generation[0] === 2,
  'premature-join': ss => ss.at(-1).joined && ss.at(-1).result.some((r: number) => r === 0),
};

for (const name of Object.keys(cases) as (keyof typeof cases)[]) {
  test(`native goal: ${name}`, { timeout: 100000 }, () => {
    const summary = checkGoal(root, output, name);

    if (name === 'positive') {
      assert(summary.states > 100, 'NontrivialExploration');
    } else {
      const trace = JSON.parse(readFileSync(join(output, name, 'graph/error-graph.json'), 'utf8'));
      const states = trace.map((step: any) => step.Node.state);

      assert(oracles[name](states), `CausalCounterexample:${name}`);
      writeFileSync(join(output, name, 'trace-summary.json'), JSON.stringify({ transitions: trace.length - 1, final: states.at(-1) }, null, 2));
    }
  });
}
