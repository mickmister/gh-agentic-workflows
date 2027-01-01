import assert from 'node:assert/strict';
import { z } from 'zod';
import { digest, goalStart, unitSchema, qualifiedResultSchema, validatePlan, PlanValidationError } from '../../src/grouped-goal/contracts.js';

const source = { repository: 'fixture/repo', commit: 'a'.repeat(40), tree: 'b'.repeat(40) };
const text = 'authored content '.repeat(1000), task = { id: 'A', revision: '1' };
const input = unitSchema.shape.input, output = qualifiedResultSchema;
const pin = { id: 'feature', version: 'v1', definition: 'a'.repeat(64), resources: 'b'.repeat(64), policy: 'c'.repeat(64), inputSchema: digest(z.toJSONSchema(input)), outputSchema: digest(z.toJSONSchema(output)) };
const workflow = { pin, notes: 'Implement an exact candidate.', context: [], requiredOutcomes: [], input, output };
const catalog = { workflows: [workflow], revision: digest([{ pin, notes: workflow.notes, context: [], requiredOutcomes: [], input: z.toJSONSchema(input), output: z.toJSONSchema(output) }]) };
const start = goalStart.parse({ key: 'one', workspace: 'one', taskRefs: [task], outcome: text, contextRefs: [] });
const graph = { revision: 'one', source, tasks: [{ ref: task, requires: [], outcome: text }] };
const proposal = { graphRevision: 'one', source, catalogRevision: catalog.revision, rationale: text, units: [{ id: 'A', tasks: [task], workflow: pin, requires: [], rationale: text, input: { source, outcome: text, contextRefs: [] }, resultContract: 'exact-source-check-independent-review/v1' as const }], blocked: [] };
const view = { goal: 'd'.repeat(64), revision: 0, start, graph, plan: null, units: [] };
const accepted = validatePlan(view, proposal, catalog);

assert.equal(start.outcome, text);
assert.equal(accepted.rationale, text);
assert.equal(accepted.units[0].input.outcome, text);
assert.equal(accepted.units[0].rationale, text);
const checks = ['17,000-character authored outcomes and rationales pass all normal schemas'];

for (const [name, raw, context, kind] of [
  ['missing coverage reports a correctable submission error', { ...proposal, units: [] }, catalog, 'submission-error'],
  ['stale graph reports a revision conflict', { ...proposal, graphRevision: 'old' }, catalog, 'revision-conflict'],
  ['invalid catalog reports a host configuration defect', proposal, { ...catalog, revision: 'f'.repeat(64) }, 'host-configuration'],
] as const) {
  assert.throws(() => validatePlan(view, raw, context), error => {
    assert(error instanceof PlanValidationError);
    assert.equal(error.diagnostics[0].kind, kind);
    assert(error.diagnostics[0].path.startsWith('$'));
    assert(error.diagnostics[0].action.length > 0);

    return true;
  });
  checks.push(name);
}

console.log(JSON.stringify({ count: checks.length, checks }));
