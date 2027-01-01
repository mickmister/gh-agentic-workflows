import { readFile, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { S3Client } from '@aws-sdk/client-s3';
import { S3Backend } from '@backloghq/opslog-s3';
import * as backlog from '../../vendor/backlog/dist/engine/index.js';
import { BacklogTracker } from '../../src/grouped-goal/backlog.js';
import { z } from 'zod';
import { AgentResult } from '../../../../packages/workflow-tools/src/agent-result.ts';
import type { AgentTurnHost } from '../../../../packages/workflow-tools/src/agent-invocation.ts';
import { digest, equal, unitSchema, qualifiedResultSchema, proposalSchema, type Graph, type Proposal, type Start, type Unit, type WorkflowPin } from '../../src/grouped-goal/contracts.js';
import { GoalStore, type Dispatch } from '../../src/grouped-goal/store.js';
import { Invocations } from '../../src/grouped-goal/invocations.js';
import { GitEvidence, ResultAuthority, candidateSchema, reviewSchema } from '../../src/grouped-goal/evidence.js';
import { featureV1, goalReconcileV1, type GoalServices } from '../../src/grouped-goal/workflows.js';
import { defineWorkflowRuntime } from '@tanstack/workflow-runtime';
import { createDrizzlePostgresWorkflowStore } from '@tanstack/workflow-store-drizzle-postgres';
import { drizzle } from 'drizzle-orm/node-postgres';

const exec = promisify(execFile);

export type Config = { database: string; repository: string; evidence: string; graph: Graph; start: Start; grouping?: string[][]; workflowChoice?: number; pause?: string[]; lostAck?: boolean; fault?: 'planner-once' | 'planner-always' | 'uncertain-planner' | 'bad-review' | 'review-once' | 'review-always'; backlog?: { endpoint: string; accessKey: string; secretKey: string; bucket: string } };

export async function binding(config: Config) {
  const pool = new pg.Pool({ connectionString: config.database });
  const texts: Record<string, string> = {};

  for (const role of ['planner', 'implementer', 'reviewer']) texts[`grouped/${role}.md`] = await readFile(new URL(`../../src/grouped-goal/${role}.md`, import.meta.url), 'utf8');
  texts['grouped/planner.json'] = JSON.stringify(z.toJSONSchema(proposalSchema));
  texts['grouped/implementer.json'] = JSON.stringify(z.toJSONSchema(candidateSchema));
  texts['grouped/reviewer.json'] = JSON.stringify(z.toJSONSchema(reviewSchema));
  texts['grouped/policy.json'] = await readFile(new URL('../../src/grouped-goal/policy.json', import.meta.url), 'utf8');
  const pin: WorkflowPin = { id: 'grouped-feature', version: 'v1', definition: digest(await readFile(new URL('../../src/grouped-goal/workflows.ts', import.meta.url), 'utf8')),
    resources: digest(texts), policy: digest(texts['grouped/policy.json']), inputSchema: digest(z.toJSONSchema(unitSchema.shape.input)), outputSchema: digest(z.toJSONSchema(qualifiedResultSchema)) };
  const workflows = [
    { pin, notes: 'Implement source changes with executable checks and independent review.', context: ['Use supplied source and task revisions; isolated Git candidate only.'], requiredOutcomes: ['exact-source-check-independent-review/v1'], input: unitSchema.shape.input.describe('Desired implementation outcome, exact source vector, and context references'), output: qualifiedResultSchema.describe('Qualified isolated Git candidate with checks, independent review and binding authority') },
    { pin: { ...pin, id: 'grouped-documentation' }, notes: 'Produce documentation changes, verifying executable examples and independently reviewing accuracy.', context: ['Documentation-only semantic option; same qualified source evidence ceiling.'], requiredOutcomes: ['exact-source-check-independent-review/v1'], input: unitSchema.shape.input.describe('Desired documentation outcome, exact source vector, and context references'), output: qualifiedResultSchema.describe('Qualified documentation Git candidate with checks and independent accuracy review') },
  ];

  for (const w of workflows) { w.pin = { ...w.pin, inputSchema: digest(z.toJSONSchema(w.input)), outputSchema: digest(z.toJSONSchema(w.output)) }; }

  const catalog = { revision: digest(workflows.map(w => ({ pin: w.pin, notes: w.notes, context: w.context, requiredOutcomes: w.requiredOutcomes, input: z.toJSONSchema(w.input), output: z.toJSONSchema(w.output) }))), workflows };
  const store = new GoalStore(pool, catalog);

  await store.migrate();
  await pool.query('create table if not exists gg_test_provider(binding text primary key, goal text, unit jsonb, admissions integer not null default 1)');
  await pool.query('create table if not exists gg_test_turns(invocation text primary key, role text, payload jsonb)');
  const git = async (...args: string[]) => (await exec('git', ['-C', config.repository, ...args])).stdout.trim();
  const host: AgentTurnHost = {
    harness: 'pi',
    async resource(parent, ref) { if (!(ref in texts)) throw Error('resource not in closure');

      return { pin: { repository: parent.value.receipt.resolved.definition.repository, commit: parent.value.receipt.resolved.definition.commit, path: ref }, text: texts[ref] }; },
    async prior() { throw Error('test host has no native session archive; no continuation claim'); },
    async run(turn) {
      await turn.authorize();
      const input = JSON.parse(turn.payload!), role = turn.prompt.pin.path.split('/').at(-1)!.split('.')[0];

      await pool.query('insert into gg_test_turns values($1,$2,$3)', [turn.submission.binding.invocation, role, input]);

      if (config.fault === 'uncertain-planner' && role === 'planner') throw Error('inference accepted then connection lost');

      let value: unknown;

      if (role === 'planner') {
        if (input.view.plan) value = input.view.plan;
        else {
          const graph: Graph = input.view.graph;
          const groups = config.grouping ?? graph.tasks.map(t => [t.ref.id]);
          const owners = new Map(groups.flatMap((g, i) => g.map(t => [t, `unit-${i}`] as const)));

          value = { graphRevision: graph.revision, source: graph.source, catalogRevision: input.catalog.revision, rationale: 'injected semantic decision below real invocation', blocked: [],
            units: groups.map((group, i) => ({ id: `unit-${i}`, tasks: group.map(id => graph.tasks.find(t => t.ref.id === id)!.ref), workflow: input.catalog.workflows[config.workflowChoice ?? 0].pin,
              requires: [...new Set(group.flatMap(id => graph.tasks.find(t => t.ref.id === id)!.requires).map(d => owners.get(d.id)!).filter(id => id !== `unit-${i}`))],
              rationale: 'agent-selected grouping', input: { outcome: group.map(id => graph.tasks.find(t => t.ref.id === id)!.outcome).join('; '), source: graph.source, contextRefs: [] },
              resultContract: 'exact-source-check-independent-review/v1' })) };
        }

        const plannerCount = Number((await pool.query("select count(*) as n from gg_test_turns where role='planner'")).rows[0].n);

        if (config.fault === 'planner-always' || config.fault === 'planner-once' && plannerCount === 1) (value as Proposal).units.pop();

        if (config.fault === 'planner-once' && plannerCount === 2 && input.feedback?.kind !== 'mechanical-rejection') throw Error('missing planner correction feedback');
      } else if (role === 'implementer') {
        const unit: Unit = input.unit;

        // Real isolated Git source effect, not a claimed candidate receipt.
        await git('checkout', '--detach', unit.input.source.commit);
        await writeFile(join(config.repository, 'delivered.txt'), unit.tasks.map(t => t.id).join('\n') + '\n');
        await git('add', 'delivered.txt'); await git('-c', 'user.name=Local implementation', '-c', 'user.email=local@example.invalid', 'commit', '-m', `Deliver ${unit.id}`);
        const commit = await git('rev-parse', 'HEAD');

        await git('checkout', '--detach', unit.input.source.commit);
        value = { commit, tasks: unit.tasks, summary: 'actual isolated git candidate' };
      } else {
        const candidate = JSON.parse(await readFile(join(config.evidence, 'git', input.candidate + '.json'), 'utf8'));
        const tree = await git('rev-parse', candidate.candidate.commit + '^{tree}');

        if (tree !== input.checks.tree) throw Error('review source tree mismatch');

        const content = await git('show', candidate.candidate.commit + ':delivered.txt');

        if (!equal(content.split('\n'), input.unit.tasks.map((t: any) => t.id))) throw Error('review actual source mismatch');

        const reviewCount = Number((await pool.query("select count(*) as n from gg_test_turns where role='reviewer'")).rows[0].n);
        const rejected = config.fault === 'review-always' || config.fault === 'review-once' && reviewCount === 1;

        value = { accepted: !rejected, candidate: input.candidate, checks: config.fault === 'bad-review' ? 'stale-check' : input.checks.id, tasks: input.unit.tasks, findings: rejected ? ['injected reviewer requests repair after inspecting real source'] : [] };
      }

      const validate = role === 'planner' ? proposalSchema : role === 'implementer' ? candidateSchema : reviewSchema;
      const result = new AgentResult(turn.submission.binding, turn.submission, payload => validate.parse(payload), turn.signal);

      await result.submit({ key: 'primary', payload: value });

      if (!result.effectsDenied) throw Error('result did not seal effects');

      // This is explicitly a deterministic service-host test record, not a forged Pi transcript.
      return { nativeId: randomUUID(), prefix: JSON.stringify({ kind: 'deterministic-host-test-record', role }) + '\n', text: '', result: null };
    },
  };
  const invocations = new Invocations(store, host, { repository: 'local/grouped', commit: 'a'.repeat(40), definition: 'grouped/workflow.yml', closure: Object.fromEntries(Object.entries(texts).map(([path, text]) => [path, digest(text)])),
    prompt: { planner: 'grouped/planner.md', implementer: 'grouped/implementer.md', reviewer: 'grouped/reviewer.md' },
    schema: { planner: 'grouped/planner.json', implementer: 'grouped/implementer.json', reviewer: 'grouped/reviewer.json' },
    policy: { planner: 'grouped/policy.json', implementer: 'grouped/policy.json', reviewer: 'grouped/policy.json' },
  }, { planner: 'planner', implementer: 'implementer', reviewer: 'independent-reviewer' }, 'deterministic-local');
  const evidence = new GitEvidence(config.repository, join(config.evidence, 'git'), [process.execPath, 'check.mjs']);
  const results = new ResultAuthority(invocations, evidence);
  let backend: S3Backend | undefined, client: S3Client | undefined;

  if (config.backlog) {
    client = new S3Client({ endpoint: config.backlog.endpoint, region: 'us-east-1', forcePathStyle: true, credentials: { accessKeyId: config.backlog.accessKey, secretAccessKey: config.backlog.secretKey } });
    backend = new S3Backend({ bucket: config.backlog.bucket, prefix: 'grouped', client });
  }

  const tracker = backend ? new BacklogTracker({ dataDir: join(process.cwd(), 'cold-metadata'), backend, agentId: `grouped-${process.pid}`, namespace: 'tasks' }, config.graph.source)
    : { async read(refs: Start['taskRefs']) { if (!equal(refs, config.start.taskRefs)) throw Error('explicit refs mismatch');

        return config.graph; } };
  const services: GoalServices = { store, invocations, actor: 'caller', tracker,
    transport: {
      async admit(dispatch) {
        await pool.query('insert into gg_test_provider(binding,goal,unit) values($1,$2,$3) on conflict do nothing', [dispatch.binding, dispatch.goal, dispatch.unit]);

        if (config.lostAck) throw Error('provider accepted, lost acknowledgement');
      },
      async reconcile(dispatch) {
        return (await pool.query('select binding from gg_test_provider where binding=$1', [dispatch.binding])).rowCount ? 'attached' : 'uncertain';
      },
    } };
  const workflowStore = createDrizzlePostgresWorkflowStore({ db: drizzle(pool) });

  await workflowStore.ensureSchema();
  const feature = featureV1({ store, invocations, git: evidence, results, actor: 'caller' });
  const goal = goalReconcileV1(services);
  const runtime = defineWorkflowRuntime({ store: workflowStore, defaultLeaseMs: 3000, workflows: {
    'grouped-feature': { version: 'v1', load: async () => feature }, 'grouped-goal-reconcile': { version: 'v1', load: async () => goal },
  } });

  return { services, store, pool, invocations, evidence, results, runtime, workflowStore, catalog, pin,
    async close() { if (backend) { await backlog.shutdown(); await backend.shutdown(); client?.destroy(); }

      await pool.end(); } };
}
