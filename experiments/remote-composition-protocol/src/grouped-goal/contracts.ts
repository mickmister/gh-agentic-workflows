import { z } from 'zod';
import { createHash } from 'node:crypto';

export function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);

  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';

  return '{' + Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => JSON.stringify(k) + ':' + canonical(v)).join(',') + '}';
}

export const digest = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');
export const id = z.string().min(1).max(500);
export const authoredText = z.string().min(1);
export const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const taskRef = z.strictObject({ id, revision: id });
export const source = z.strictObject({ repository: id, commit: z.string().regex(/^[a-f0-9]{40,64}$/), tree: z.string().regex(/^[a-f0-9]{40,64}$/) });
export const workflowPin = z.strictObject({ id, version: id, definition: hash, resources: hash, policy: hash, inputSchema: hash, outputSchema: hash });
export const goalStart = z.strictObject({ key: id, workspace: id, taskRefs: z.array(taskRef).min(1), outcome: authoredText, contextRefs: z.array(id) });
export const graphSchema = z.strictObject({ revision: id, source, tasks: z.array(z.strictObject({ ref: taskRef, requires: z.array(taskRef), outcome: authoredText })) });
export const unitSchema = z.strictObject({ id, tasks: z.array(taskRef).min(1), workflow: workflowPin, requires: z.array(id), rationale: authoredText,
  input: z.strictObject({ outcome: authoredText, source, contextRefs: z.array(id) }), resultContract: z.literal('exact-source-check-independent-review/v1') });
export const proposalSchema = z.strictObject({ graphRevision: id, source, catalogRevision: hash, rationale: authoredText, units: z.array(unitSchema),
  blocked: z.array(z.strictObject({ task: taskRef, reason: authoredText })) });
export const executionScopeSchema = z.strictObject({ goal: hash, actor: id, workspace: id, binding: hash, authority: hash, generation: z.number().int().positive() });
export type ExecutionScope = z.infer<typeof executionScopeSchema>;
export const qualifiedResultSchema = z.strictObject({ scope: executionScopeSchema, round: z.number().int().min(0).max(1), unit: id, tasks: z.array(taskRef), source, candidate: id, checks: id, review: id,
  implementInvocation: hash, reviewInvocation: hash, delivery: z.literal('isolated-git-candidate'), evidenceDigest: hash });
export type Start = z.infer<typeof goalStart>;
export type TaskRef = z.infer<typeof taskRef>;
export type Graph = z.infer<typeof graphSchema>;
export type Unit = z.infer<typeof unitSchema>;
export type Proposal = z.infer<typeof proposalSchema>;
export type QualifiedResult = z.infer<typeof qualifiedResultSchema>;
export type Source = z.infer<typeof source>;
export type WorkflowPin = z.infer<typeof workflowPin>;
export type Catalog = { revision: string; workflows: { pin: WorkflowPin; notes: string; context: string[]; requiredOutcomes: string[]; input: z.ZodType; output: z.ZodType }[] };

export function catalogContext(catalog: Catalog) {
  const workflows = catalog.workflows.map(w => ({ pin: w.pin, notes: w.notes, context: w.context, requiredOutcomes: w.requiredOutcomes,
    input: z.toJSONSchema(w.input), output: z.toJSONSchema(w.output) }));

  if (digest(workflows) !== catalog.revision) throw Error('catalog semantic revision mismatch');

  for (const w of workflows) if (digest(w.input) !== w.pin.inputSchema || digest(w.output) !== w.pin.outputSchema) throw Error('catalog schema pin mismatch');

  return { revision: catalog.revision, workflows };
}

export type PlanView = { goal: string; revision: number; start: Start; graph: Graph; plan: Proposal | null;
  units: { id: string; binding: string; unit: Unit; state: 'pending' | 'attempted' | 'attached' | 'qualified'; result: QualifiedResult | null }[] };
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);

function unique(values: string[], label: string) { if (new Set(values).size !== values.length) throw Error(`duplicate ${label}`); }

function acyclic(nodes: string[], edges: (node: string) => string[]) {
  const visiting = new Set<string>(), done = new Set<string>(), all = new Set(nodes);

  const visit = (n: string) => {
    if (!all.has(n)) throw Error('dangling dependency');

    if (visiting.has(n)) throw Error('cyclic dependency');

    if (done.has(n)) return;

    visiting.add(n); for (const d of edges(n)) visit(d); visiting.delete(n); done.add(n);
  };

  for (const n of nodes) visit(n);
}

/** Mechanical acceptance only. Scope comes from explicit caller refs, never tracker membership. */
export function validateGraph(start: Start, raw: unknown): Graph {
  const graph = graphSchema.parse(raw), refs = new Map(start.taskRefs.map(t => [t.id, t]));

  unique(start.taskRefs.map(t => t.id), 'caller task'); unique(graph.tasks.map(t => t.ref.id), 'graph task');

  if (graph.tasks.length !== refs.size) throw Error('missing task coverage');

  const tasks = new Map(graph.tasks.map(t => [t.ref.id, t]));

  for (const t of graph.tasks) {
    if (!refs.has(t.ref.id)) throw Error('unauthorized task');

    if (!same(refs.get(t.ref.id), t.ref)) throw Error('stale task revision');

    unique(t.requires.map(d => d.id), 'task dependency');

    for (const d of t.requires) {
      if (!tasks.has(d.id)) throw Error('dangling dependency: explicit scope expansion or external qualification required');

      if (!same(tasks.get(d.id)!.ref, d)) throw Error('stale prerequisite revision');
    }
  }

  acyclic([...tasks.keys()], n => tasks.get(n)!.requires.map(d => d.id));

  return graph;
}

export type PlanDiagnostic = { kind: 'submission-error' | 'revision-conflict' | 'host-configuration'; path: string; message: string; action: string };
export class PlanValidationError extends Error {
  constructor(readonly diagnostics: PlanDiagnostic[]) { super(diagnostics.map(d => `${d.path}: ${d.message}; ${d.action}`).join('\n')); }
}

/** This classification is shared by pre-seal submission and transactional acceptance. */
export function validatePlan(view: PlanView, raw: unknown, catalog: Catalog): Proposal {
  try { catalogContext(catalog); validateGraph(view.start, view.graph); }
  catch (error) { throw new PlanValidationError([{ kind: 'host-configuration', path: '$host', message: String(error), action: 'Repair the retained graph/catalog in the host; do not spend planner corrections.' }]); }

  try { return validatePlanSubmission(view, raw, catalog); }
  catch (error) {
    if (error instanceof z.ZodError) throw new PlanValidationError(error.issues.map(i => ({ kind: 'submission-error', path: '$.' + i.path.join('.'), message: i.message, action: 'Use the supplied schema and exact catalog input contract.' })));

    const message = error instanceof Error ? error.message : String(error);
    const rules: [RegExp, string, string][] = [
      [/stale graph\/source/, '$.graphRevision/source', 'Copy the current graph revision and full source pin.'],
      [/stale catalog/, '$.catalogRevision', 'Use the current catalog revision.'],
      [/task|coverage/, '$.units[].tasks / $.blocked[].task', 'Cover each supplied exact task revision exactly once; do not invent refs.'],
      [/workflow pin/, '$.units[].workflow', 'Copy an entire allowed workflow pin from catalog.workflows.'],
      [/unit source/, '$.units[].input.source', 'Copy the exact graph source pin.'],
      [/internal sequence/, '$.units[].tasks', 'Order prerequisites before their dependents.'],
      [/external intermediate/, '$.units[].tasks', 'Split the group so outside consumers can observe the prerequisite result.'],
      [/remain blocked/, '$.blocked', 'Keep descendants of blocked prerequisites explicitly blocked.'],
      [/prerequisite|dependency/, '$.units[].requires', 'Use exactly the distinct external owner unit IDs of task prerequisites; no self, missing, invented or cyclic edges.'],
      [/binding|retained unit/, '$.units', 'Preserve every retained unit byte-for-byte.'],
    ];
    const rule = rules.find(([pattern]) => pattern.test(message));

    throw new PlanValidationError([{ kind: /^stale/.test(message) ? 'revision-conflict' : 'submission-error', path: rule?.[1] ?? '$.units', message, action: rule?.[2] ?? 'Use unique unit IDs and follow the supplied structural contract.' }]);
  }
}

function validatePlanSubmission(view: PlanView, raw: unknown, catalog: Catalog): Proposal {
  const p = proposalSchema.parse(raw), graph = validateGraph(view.start, view.graph);

  if (p.graphRevision !== graph.revision || !same(p.source, graph.source)) throw Error('stale graph/source');

  if (p.catalogRevision !== catalog.revision) throw Error('stale catalog');

  unique(p.units.map(u => u.id), 'unit');
  const owner = new Map<string, string>(), tasks = new Map(graph.tasks.map(t => [t.ref.id, t]));

  function cover(ref: TaskRef, unit: string) {
    if (!tasks.has(ref.id)) throw Error('unauthorized task');

    if (!same(tasks.get(ref.id)!.ref, ref)) throw Error('stale task revision');

    if (owner.has(ref.id)) throw Error('duplicate task coverage');

    owner.set(ref.id, unit);
  }

  for (const u of p.units) {
    const workflow = catalog.workflows.find(w => same(w.pin, u.workflow));

    if (!workflow) throw Error('unauthorized workflow pin');

    workflow.input.parse(u.input);

    if (!same(u.input.source, graph.source)) throw Error('stale unit source');

    unique(u.requires, 'unit prerequisite');
    for (const t of u.tasks) cover(t, u.id);
  }

  for (const b of p.blocked) cover(b.task, '\0blocked');

  if (owner.size !== tasks.size) throw Error('missing task coverage');

  const units = new Map(p.units.map(u => [u.id, u]));

  acyclic([...units.keys()], n => units.get(n)!.requires);

  for (const u of p.units) {
    const positions = new Map(u.tasks.map((t, i) => [t.id, i]));
    const required = new Set<string>();

    for (const t of u.tasks) for (const d of tasks.get(t.id)!.requires) {
      const parent = owner.get(d.id)!;

      if (parent === u.id) {
        if (positions.get(d.id)! >= positions.get(t.id)!) throw Error('internal sequence not topological');

        // v1 groups cannot hide an intermediate result needed by an outside task.
        if (graph.tasks.some(other => owner.get(other.ref.id) !== u.id && other.requires.some(r => r.id === d.id))) throw Error('external intermediate result requires split');
      } else {
        if (parent === '\0blocked') throw Error('dependent unit must explicitly remain blocked');

        required.add(parent);
      }
    }

    if (!same([...required].sort(), [...u.requires].sort())) throw Error('missing or invented unit prerequisites');
  }

  // Accepted bindings, including terminal evidence, never silently rebind during repair.
  for (const old of view.units) if (!same(units.get(old.id), old.unit)) throw Error('overlapping active binding or changed retained unit');

  return p;
}

export const equal = same;
