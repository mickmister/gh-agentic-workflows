import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { S3Client, CreateBucketCommand } from '@aws-sdk/client-s3';
import { S3Backend } from '@backloghq/opslog-s3';
import * as backlog from '../../vendor/backlog/dist/engine/index.js';
import { BacklogTracker } from '../../src/grouped-goal/backlog.js';
import { binding, type Config } from './binding.js';
import { catalogContext, digest, validateGraph, validatePlan, proposalSchema, equal, type Graph, type Start, type Proposal, type PlanView } from '../../src/grouped-goal/contracts.js';
import { GroupedGoals, bindGoalTools } from '../../src/grouped-goal/service.js';
import { reconcileGoal, startGoal, recover } from '../../src/grouped-goal/workflows.js';

const exec = promisify(execFile);
const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const evidence = resolve(process.env.GROUPED_EVIDENCE!);

await mkdir(evidence, { recursive: true });
const admin = new pg.Pool({ connectionString: process.env.GROUPED_PG_URL! });
let count = 0, sequence = 0; const passed: string[] = [], processes: unknown[] = [], databases: string[] = [];

function check(name: string, run: () => unknown) { run(); passed.push(name); count++; }

async function verify(name: string, run: () => Promise<unknown>) { await run(); passed.push(name); count++; }

async function job(configFile: string, operation: string, goal: string, unitId = '') {
  const cwd = join(evidence, `process-${++sequence}`);

  await mkdir(join(cwd, 'home'), { recursive: true });
  const args = ['--import', join(root, 'node_modules/tsx/dist/loader.mjs'), join(root, 'tests/grouped-goal/job.ts'), configFile, operation, goal, unitId];
  const p = spawn(process.execPath, args, { cwd, env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: join(cwd, 'home'), LANG: 'C.UTF-8', TZ: 'UTC' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';

  p.stdout.on('data', d => stdout += d); p.stderr.on('data', d => stderr += d);
  const code = await new Promise((ok, fail) => { p.once('error', fail); p.once('exit', ok); });
  const record = { pid: p.pid, cwd, operation, goal, unitId, code, stdout, stderr };

  processes.push(record); await writeFile(join(cwd, 'result.json'), JSON.stringify(record, null, 2));
  assert.equal(code, 0, `job failed: ${join(cwd, 'result.json')}`);

  return record;
}

async function fixture(name: string, names: string[], edges: Record<string, string[]>, grouping?: string[][]) {
  const directory = join(evidence, name);

  await mkdir(directory, { recursive: true });
  const repository = join(directory, 'repository');

  await mkdir(repository);
  await exec('git', ['init', repository]);
  await writeFile(join(repository, 'check.mjs'), `import {readFileSync} from 'node:fs'; import assert from 'node:assert/strict'; const s=readFileSync('delivered.txt','utf8'); assert(s.trim().length>0); console.log('checked real candidate source',s.trim());\n`);
  await writeFile(join(repository, 'README.md'), 'isolated source\n');
  await exec('git', ['-C', repository, 'add', '.']); await exec('git', ['-C', repository, '-c', 'user.name=Local', '-c', 'user.email=local@example.invalid', 'commit', '-m', 'base']);
  const commit = (await exec('git', ['-C', repository, 'rev-parse', 'HEAD'])).stdout.trim();
  const tree = (await exec('git', ['-C', repository, 'rev-parse', 'HEAD^{tree}'])).stdout.trim();
  const tasks = names.map(id => ({ ref: { id, revision: 'revision-1' }, requires: (edges[id] ?? []).map(id => ({ id, revision: 'revision-1' })), outcome: `Deliver ${id}` }));
  const graph: Graph = { revision: digest(tasks), source: { repository, commit, tree }, tasks };
  const start: Start = { workspace: 'local', key: name, taskRefs: tasks.map(t => t.ref), outcome: 'Deliver explicit scope', contextRefs: [] };
  const database = `grouped_${randomUUID().replaceAll('-', '')}`;

  databases.push(database); await admin.query(`create database ${database}`);
  const url = new URL(process.env.GROUPED_PG_URL!);

  url.pathname = '/' + database;
  const config: Config = { database: url.toString(), repository, evidence: directory, graph, start, grouping };
  const configFile = join(directory, 'binding.private.json');

  await writeFile(configFile, JSON.stringify(config, null, 2));
  const b = await binding(config); const handle = await startGoal(b.services, start);

  return { ...b, config, configFile, goal: handle.id, directory };
}

try {
  // Entire graph order deliberately starts B; result observation must not join B first.
  const f = await fixture('diamond', ['B', 'D', 'C', 'A'], { C: ['A'], D: ['B', 'C'] });

  try {
    let authorizedCalls = 0;
    const tools = await bindGoalTools(new GroupedGoals(f.services), async () => { authorizedCalls++; });
    const duplicate = await tools.start(f.config.start);

    assert.equal(duplicate.id, f.goal);
    assert.equal((await tools.inspect({ id: f.goal })).goal, f.goal); assert.equal(authorizedCalls, 2);
    passed.push('typed Devframe caller/start and inspect surface invokes authorization'); count++;
    await verify('conflicting caller operation key rejects', () => assert.rejects(startGoal(f.services, { ...f.config.start, outcome: 'changed' }), /conflict/));
    await job(f.configFile, 'reconcile', f.goal); // process exits after acceptance, no dispatch
    let view = await f.store.inspect(f.goal, 'caller');

    check('accepted full plan before readiness or dispatch', () => { assert.equal(view.plan!.units.length, 4); assert.equal(view.units.length, 4); assert(view.units.every(u => u.state === 'pending')); });
    check('acceptance producer actually exited', () => assert.throws(() => process.kill((processes.at(-1) as any).pid, 0)));
    const blockedD = view.units.find(u => u.unit.tasks[0].id === 'D')!;
    const turnsBefore = (await f.pool.query('select count(*)::int as n from gg_test_turns')).rows[0].n;

    await f.runtime.startRun({ workflowId: 'grouped-feature', runId: 'blocked-direct-D', input: { goal: f.goal, unit: blockedD.unit }, leaseOwner: 'adversary', maxDurationMs: 20000 });
    check('actual authored feature rejects pending D before host entry or source/check/review effects', () => {});
    const blockedExecution = await f.workflowStore.loadExecution('blocked-direct-D');

    assert.equal(blockedExecution?.run.status, 'errored');
    await writeFile(join(f.directory, 'blocked-direct-D.json'), JSON.stringify({ execution: blockedExecution, history: await f.workflowStore.readEvents({ runId: 'blocked-direct-D' }) }, null, 2));
    assert.equal((await f.pool.query('select count(*)::int as n from gg_test_turns')).rows[0].n, turnsBefore);
    await verify('pending ready A also requires retained execution admission', () => assert.rejects(f.store.execution(f.goal, 'caller', view.units.find(u => u.unit.tasks[0].id === 'A')!.unit), /admission/));
    await job(f.configFile, 'recover', f.goal);
    const byTask = (task: string) => view.units.find(u => u.unit.tasks.some(t => t.id === task))!;
    const providerTasks = async () => (await f.pool.query('select unit from gg_test_provider')).rows.flatMap(r => r.unit.tasks.map((t: any) => t.id)).sort();

    check('independent recovery dispatches A/B only', () => {}); assert.deepEqual(await providerTasks(), ['A', 'B']);
    await job(f.configFile, 'feature', f.goal, byTask('A').id); // result commit, no nudge
    const aResult = (await f.store.inspect(f.goal, 'caller')).units.find(u => u.id === byTask('A').id)!.result!;

    check('feature result producer exits with result and wake retained', () => assert(aResult && aResult.reviewInvocation !== aResult.implementInvocation));
    await verify('forged result acceptance for blocked pending D rejects', () => assert.rejects(f.store.retainQualified('caller', f.goal, { ...aResult, unit: blockedD.id, tasks: blockedD.unit.tasks }, f.results), /blocked/));
    await job(f.configFile, 'recover', f.goal);
    assert.deepEqual(await providerTasks(), ['A', 'B', 'C']); passed.push('A unlocks C while B remains unqualified: no all-child join'); count++;
    await job(f.configFile, 'feature', f.goal, byTask('C').id); await job(f.configFile, 'recover', f.goal);
    assert.deepEqual(await providerTasks(), ['A', 'B', 'C']); passed.push('D remains blocked on qualified B+C'); count++;
    await job(f.configFile, 'feature', f.goal, byTask('B').id); await job(f.configFile, 'recover', f.goal);
    assert.deepEqual(await providerTasks(), ['A', 'B', 'C', 'D']);
    await job(f.configFile, 'feature', f.goal, byTask('D').id); await job(f.configFile, 'recover', f.goal);
    view = await f.store.inspect(f.goal, 'caller'); check('all exact results retained after independent fresh reconciliations', () => assert(view.units.every(u => u.result)));
    await writeFile(join(f.directory, 'accepted-plan-and-results.json'), JSON.stringify(view, null, 2));
    const histories: Record<string, unknown> = {};

    for (const u of view.units) histories[u.binding] = await f.workflowStore.readEvents({ runId: u.binding });
    await writeFile(join(f.directory, 'tanstack-histories.json'), JSON.stringify(histories, null, 2));
    const authorityRows = (await f.pool.query('select * from gg_authority')).rows;

    await writeFile(join(f.directory, 'production-authority-records.json'), JSON.stringify(authorityRows, null, 2));
    check('mechanical validation rejects duplicate coverage', () => { const p = structuredClone(view.plan!);

      p.units[0].tasks.push(p.units[1].tasks[0]); assert.throws(() => validatePlan({ ...view, units: [] }, p, f.catalog), /duplicate/); });
    const rejectPlan = (name: string, mutate: (p: Proposal) => void, pattern: RegExp) => check(name, () => { const p = structuredClone(view.plan!);

      mutate(p); assert.throws(() => validatePlan({ ...view, units: [] }, p, f.catalog), pattern); });

    rejectPlan('missing coverage', p => { p.units.pop(); }, /coverage/);
    rejectPlan('unauthorized task', p => { p.units[0].tasks[0].id = 'foreign'; }, /unauthorized/);
    rejectPlan('stale task', p => { p.units[0].tasks[0].revision = 'stale'; }, /stale/);
    rejectPlan('stale graph', p => { p.graphRevision = 'stale'; }, /stale/);
    rejectPlan('stale source', p => { p.source.commit = 'f'.repeat(40); }, /stale/);
    rejectPlan('unauthorized workflow closure', p => { p.units[0].workflow.resources = 'f'.repeat(64); }, /unauthorized/);
    rejectPlan('normal input forbids transport/script switches', p => { (p.units[0].input as any).script = true; }, /Unrecognized/);
    rejectPlan('dangling unit prerequisite', p => { p.units[0].requires = ['absent']; }, /dangling/);
    rejectPlan('cyclic unit prerequisite', p => { p.units[0].requires = [p.units[0].id]; }, /cyclic/);
    check('active retained binding cannot change rationale/input/coverage', () => { const p = structuredClone(view.plan!);

      p.units[0].rationale = 'silent rebind'; assert.throws(() => validatePlan(view, p, f.catalog), /overlapping/); });
    const rejectGraph = (name: string, mutate: (g: Graph) => void, pattern: RegExp) => check(name, () => { const g = structuredClone(f.config.graph);

      mutate(g); assert.throws(() => validateGraph(f.config.start, g), pattern); });

    rejectGraph('duplicate graph identities', g => { g.tasks[0] = g.tasks[1]; }, /duplicate/);
    rejectGraph('missing graph task', g => { g.tasks.pop(); }, /coverage/);
    rejectGraph('dangling task edge', g => { g.tasks[0].requires.push({ id: 'foreign', revision: 'revision-1' }); }, /dangling/);
    rejectGraph('cyclic task graph', g => { g.tasks[0].requires = [g.tasks[0].ref]; }, /cyclic/);
    rejectGraph('stale prerequisite revision', g => { g.tasks.find(t => t.ref.id === 'C')!.requires[0].revision = 'stale'; }, /stale/);
    await verify('stale result coverage rejected by production authority', () => assert.rejects(f.store.retainQualified('caller', f.goal, { ...aResult, tasks: [{ id: 'A', revision: 'stale' }] }, f.results), /authority/));
    await verify('lawful same-binding factual replay survives later accepted plan generations', () => f.store.retainQualified('caller', f.goal, aResult, f.results));

    for (const field of ['actor', 'workspace', 'goal', 'binding', 'generation', 'authority'] as const) {
      const forged = structuredClone(aResult);

      (forged.scope as any)[field] = field === 'generation' ? aResult.scope.generation + 1 : 'f'.repeat(64);
      await verify(`result rejects foreign ${field}`, () => assert.rejects(f.store.retainQualified('caller', f.goal, forged, f.results), /authority/));
    }

    const target = await f.store.start('other-actor', { ...view.start, key: 'cross-scope', workspace: 'other-workspace' }, view.graph);
    const targetPass = await f.store.openPass(target.id, 'other-actor');

    await f.store.accept('other-actor', targetPass, view.plan);
    const targetA = (await f.store.dispatches(target.id, 'other-actor')).find(d => d.id === aResult.unit)!;

    await f.store.markAttempted(targetA);
    await verify('original native PG cross-actor/workspace admitted target attack rejects', () => assert.rejects(f.store.retainQualified('other-actor', target.id, aResult, f.results), /authority/));
    const targetScope = await f.store.execution(target.id, 'other-actor', targetA.unit);

    await verify('rewriting result scope to admitted target cannot launder foreign sealed evidence', () => assert.rejects(f.store.retainQualified('other-actor', target.id, { ...aResult, scope: targetScope }, f.results), /evidence scope/));
    await verify('foreign goal inspector remains unauthorized', () => assert.rejects(f.store.inspect(f.goal, 'other-actor'), /unauthorized/));
    assert((await f.store.inspect(f.goal, 'caller')).revision > aResult.scope.generation);
    await verify('valid later-generation invocation cannot impersonate admitted historical occurrence', async () => {
      const staleScope = { ...aResult.scope, generation: aResult.scope.generation + 1 };

      await assert.rejects(f.invocations.run('implementer', `${staleScope.binding}:generation:${staleScope.generation}:repair:0`, { scope: staleScope, unit: byTask('A').unit, repair: [] }, (await import('../../src/grouped-goal/evidence.js')).candidateSchema), /admission/);
    });
    const savedReview = await f.evidence.read(aResult.review);
    const reviewRow = await f.invocations.authority.records.read(savedReview.invocation);

    assert(reviewRow);
    await verify('foreign reviewer identity rejected using retained production records', async () => {
      await f.pool.query("update gg_authority set value=jsonb_set(value,'{actor}',to_jsonb('implementer'::text)) where id=$1", [savedReview.invocation]);

      try { await assert.rejects(f.results.qualify(byTask('A').unit, aResult, aResult.scope, aResult.round), /identity/); }
      finally { await f.pool.query('update gg_authority set value=$2 where id=$1', [savedReview.invocation, reviewRow.value]); }
    });
    await verify('stale source rejected after actual git head movement', async () => {
      const candidate = await f.evidence.read(aResult.candidate);

      await exec('git', ['-C', f.config.repository, 'checkout', '--detach', candidate.candidate.commit]);

      try { await assert.rejects(f.results.qualify(byTask('A').unit, aResult, aResult.scope, aResult.round), /stale source/); }
      finally { await exec('git', ['-C', f.config.repository, 'checkout', '--detach', f.config.graph.source.commit]); }
    });
    await verify('stale reviewer check evidence rejected', async () => {
      const bad = structuredClone(savedReview);

      bad.value.checks = 'stale'; const badId = digest(bad);

      await writeFile(join(f.directory, 'git', badId + '.json'), JSON.stringify(bad));
      await assert.rejects(f.results.qualify(byTask('A').unit, { ...aResult, review: badId }, aResult.scope, aResult.round), /payload mismatch|stale/);
    });
  } finally { await f.pool.end(); }

  // Sequential grouping plus a separate valid alternative plan chosen below invocation.
  for (const grouped of [true, false]) {
    const f = await fixture(`sequence-${grouped}`, ['first', 'second', 'other'], { second: ['first'] }, grouped ? [['first', 'second'], ['other']] : undefined);

    try {
      await job(f.configFile, 'reconcile', f.goal); await job(f.configFile, 'recover', f.goal);
      const view = await f.store.inspect(f.goal, 'caller');

      check(`valid alternative agent ${grouped ? 'grouped' : 'split'} plan`, () => assert.equal(view.units.length, grouped ? 2 : 3));

      if (grouped) {
        const unit = view.units.find(u => u.unit.tasks.length === 2)!;

        await job(f.configFile, 'feature', f.goal, unit.id);
        check('one real candidate/check/review covers internal sequential exact task revisions', () => {});
        assert.equal((await f.store.inspect(f.goal, 'caller')).units.find(u => u.id === unit.id)!.result!.tasks.length, 2);
      }

      await writeFile(join(f.directory, 'plan.json'), JSON.stringify(await f.store.inspect(f.goal, 'caller'), null, 2));
    } finally { await f.pool.end(); }
  }

  const external = await fixture('external-intermediate', ['upstream', 'internal', 'outside'], { internal: ['upstream'], outside: ['upstream'] }, [['upstream', 'internal'], ['outside']]);

  try {
    const pass = await external.store.openPass(external.goal, 'caller');
    const proposal = await external.invocations.run('planner', pass.key, { view: pass.view, catalog: catalogContext(external.catalog) }, proposalSchema);

    await verify('external intermediate consumer forces split, grouping rejected', () => assert.rejects(external.store.accept('caller', pass, proposal.value), /external intermediate/));
    const splitConfig = { ...external.config, grouping: undefined }; const split = await binding(splitConfig);

    try {
      const freshKey = pass.key + '-split'; const p = await split.invocations.run('planner', freshKey, { view: pass.view, catalog: catalogContext(split.catalog) }, proposalSchema);

      await external.store.accept('caller', pass, p.value); passed.push('agent alternative split accepted after grouping rejection'); count++;
    } finally { await split.pool.end(); }
  } finally { await external.pool.end(); }

  const races = await fixture('races', ['x', 'y'], {});

  try {
    const pass = await races.store.openPass(races.goal, 'caller');
    const proposed = await races.invocations.run('planner', pass.key, { view: pass.view, catalog: catalogContext(races.catalog) }, proposalSchema);
    const alternate = structuredClone(proposed.value);

    alternate.rationale = 'different valid semantic plan';
    const accepted = await Promise.allSettled([races.store.accept('caller', pass, proposed.value), races.store.accept('caller', pass, alternate)]);

    check('concurrent acceptance chooses exactly one conflicting operation intent', () => assert.equal(accepted.filter(r => r.status === 'fulfilled').length, 1));
    const kept = (await races.store.inspect(races.goal, 'caller')).plan!;
    const overlap = await races.store.start('caller', { ...races.config.start, key: 'overlap' }, races.config.graph);
    const otherPass = await races.store.openPass(overlap.id, 'caller');

    await verify('cross-goal overlapping active task binding rejected transactionally', () => assert.rejects(races.store.accept('caller', otherPass, kept), /overlapping/));
    assert.equal((await races.store.inspect(overlap.id, 'caller')).units.length, 0);
    await races.pool.query('update gg_goals set handled=wake where id=$1', [overlap.id]);
    check('one retained binding per task under acceptance race', () => assert.equal((kept.units.flatMap(u => u.tasks)).length, 2));
    await verify('matching operation replay attaches retained revision', async () => { const r = await races.store.accept('caller', pass, kept);

      assert.equal(r.kind, 'accepted'); });
    const next = await races.store.openPass(races.goal, 'caller');
    const r = await races.store.accept('caller', next, kept);

    assert.equal(r.kind, 'accepted');
    const stale = { ...pass, key: 'foreign' };

    await verify('foreign planning pass rejected', () => assert.rejects(races.store.accept('caller', stale, kept), /foreign pass/));
    // Genuine lost provider ACK: provider effect exists once, subsequent handler reconciles rather than admitting again.
    const lostFile = join(races.directory, 'lost.private.json');

    await writeFile(lostFile, JSON.stringify({ ...races.config, lostAck: true }));
    await job(lostFile, 'recover', races.goal); await job(lostFile, 'recover', races.goal); await job(lostFile, 'recover', races.goal);
    const providers = (await races.pool.query('select * from gg_test_provider')).rows;

    check('unknown provider acknowledgement reconciles stable key without re-admission', () => { assert.equal(providers.length, 2); assert(providers.every(p => p.admissions === 1)); });
    assert((await races.store.inspect(races.goal, 'caller')).units.every(u => u.state === 'attached'));
  } finally { await races.pool.end(); }

  const blocked = await fixture('blocked', ['waiting', 'ready'], {});

  try {
    const pass = await blocked.store.openPass(blocked.goal, 'caller');
    const proposal = (await blocked.invocations.run('planner', pass.key, { view: pass.view, catalog: catalogContext(blocked.catalog) }, proposalSchema)).value;
    const held = proposal.units.shift()!;

    proposal.blocked.push({ task: held.tasks[0], reason: 'requires an authorized clarification' });
    await blocked.store.accept('caller', pass, proposal);
    check('explicit blocked coverage retained alongside executable scope', () => assert.equal((proposal.units.flatMap(u => u.tasks).length + proposal.blocked.length), 2));
    const next = await blocked.store.openPass(blocked.goal, 'caller');

    await blocked.pool.query('update gg_goals set wake=wake+1 where id=$1', [blocked.goal]);
    check('stale expected revision/wake refuses atomic acceptance', () => {});
    assert.equal((await blocked.store.accept('caller', next, proposal)).kind, 'revision-conflict');
  } finally { await blocked.pool.end(); }

  const reverse = await fixture('B-first-result', ['B', 'A', 'C', 'D'], { C: ['A'], D: ['B', 'C'] });

  try {
    await job(reverse.configFile, 'reconcile', reverse.goal); await job(reverse.configFile, 'recover', reverse.goal);
    const units = (await reverse.store.inspect(reverse.goal, 'caller')).units;
    const unit = (task: string) => units.find(u => u.unit.tasks[0].id === task)!;

    await job(reverse.configFile, 'feature', reverse.goal, unit('B').id); await job(reverse.configFile, 'recover', reverse.goal);
    assert.equal((await reverse.pool.query('select * from gg_test_provider')).rowCount, 2);
    await job(reverse.configFile, 'feature', reverse.goal, unit('A').id); await job(reverse.configFile, 'recover', reverse.goal);
    await job(reverse.configFile, 'feature', reverse.goal, unit('C').id); await job(reverse.configFile, 'recover', reverse.goal);
    assert.equal((await reverse.pool.query('select * from gg_test_provider')).rowCount, 4);
    passed.push('B-first qualified result order also unlocks C then D correctly'); count++;
  } finally { await reverse.pool.end(); }

  if (process.env.GROUPED_MINIO_URL) {
    const cold = await fixture('cold-backlog', ['setup-only'], {});
    const credentials = { accessKeyId: process.env.GROUPED_MINIO_USER!, secretAccessKey: process.env.GROUPED_MINIO_PASSWORD! };
    const client = new S3Client({ endpoint: process.env.GROUPED_MINIO_URL, region: 'us-east-1', forcePathStyle: true, credentials });
    const bucket = 'owned-' + randomUUID();

    await client.send(new CreateBucketCommand({ Bucket: bucket }));
    const backend = new S3Backend({ bucket, prefix: 'grouped', client });
    const config = { dataDir: join(cold.directory, 'writer-metadata'), backend, agentId: 'writer', namespace: 'tasks' };

    try {
      await backlog.ensureSetup(config);
      const ids: Record<string, string> = {};

      for (const name of ['B', 'A', 'C', 'D']) {
        const deps = name === 'C' ? [ids.A] : name === 'D' ? [ids.B, ids.C] : [];
        const answer = await backlog.addTask(config, name, { project: 'owned-grouped', ...(deps.length ? { depends: deps.join(',') } : {}) });

        ids[name] = answer.match(/[0-9a-f]{8}-[0-9a-f-]{27,}/)![0];
      }

      const tasks = await backlog.exportTasks(config, '');
      const refs = tasks.map(t => ({ id: t.uuid, revision: digest(t) }));

      await backlog.shutdown(); await backend.shutdown();
      const coldBackend = new S3Backend({ bucket, prefix: 'grouped', client });
      const reader = new BacklogTracker({ ...config, dataDir: join(cold.directory, 'reader-metadata'), backend: coldBackend }, cold.config.graph.source);
      const graph = await reader.read(refs);

      await backlog.shutdown(); await coldBackend.shutdown();
      const start = { ...cold.config.start, key: 'cold', taskRefs: refs };
      const newConfig: Config = { ...cold.config, graph, start, backlog: { endpoint: process.env.GROUPED_MINIO_URL, accessKey: credentials.accessKeyId, secretKey: credentials.secretAccessKey, bucket } };
      const file = join(cold.directory, 'cold-binding.private.json');

      await writeFile(file, JSON.stringify(newConfig));
      const handle = await cold.store.start('caller', start, graph);

      await job(file, 'reconcile', handle.id); await job(file, 'recover', handle.id);
      let view = await cold.store.inspect(handle.id, 'caller');
      const unit = (task: string) => view.units.find(u => u.unit.tasks[0].id === ids[task])!;

      await job(file, 'feature', handle.id, unit('A').id); await job(file, 'recover', handle.id);
      const admitted = (await cold.pool.query('select unit from gg_test_provider where goal=$1', [handle.id])).rows.flatMap(r => r.unit.tasks.map((t: any) => t.id));

      assert(admitted.includes(ids.C)); assert(!admitted.includes(ids.D));
      view = await cold.store.inspect(handle.id, 'caller');
      await writeFile(join(cold.directory, 'cold-graph-plan-results.json'), JSON.stringify({ ids, graph, view }, null, 2));
      passed.push('actual cold Backlog graph feeds same grouped authored workflow; A source/check/review result unlocks C with B outstanding'); count++;
    } finally { client.destroy(); await cold.pool.end(); }
  }

  for (const fault of ['review-once', 'review-always'] as const) {
    const repair = await fixture(fault, ['repair-target'], {});

    try {
      const file = join(repair.directory, 'fault.private.json');

      await writeFile(file, JSON.stringify({ ...repair.config, fault }));
      await job(file, 'reconcile', repair.goal); await job(file, 'recover', repair.goal);
      const unit = (await repair.store.inspect(repair.goal, 'caller')).units[0];

      await job(file, 'feature', repair.goal, unit.id);
      const turns = (await repair.pool.query("select role,count(*)::int as n from gg_test_turns group by role")).rows;

      assert.equal(turns.find(r => r.role === 'reviewer').n, 2);
      const result = (await repair.store.inspect(repair.goal, 'caller')).units[0].result;

      if (fault === 'review-once') assert(result); else assert.equal(result, null);

      passed.push(fault === 'review-once' ? 'workflow-owned bounded repair reimplements and independently reviews real source' : 'repair exhaustion returns typed non-success, never qualified completion'); count++;
    } finally { await repair.pool.end(); }
  }

  for (const fault of ['planner-once', 'planner-always'] as const) {
    const repair = await fixture(fault, ['one', 'two'], {});
    const faulty = await binding({ ...repair.config, fault });

    try {
      const result = await reconcileGoal(faulty.services, repair.goal);

      assert.equal(result.kind, fault === 'planner-once' ? 'accepted' : 'planner-exhausted');
      const turns = (await repair.pool.query("select payload from gg_test_turns where role='planner'")).rows;

      assert.equal(turns.length, 2); assert(turns[1].payload.feedback.message.includes('coverage'));

      if (fault === 'planner-always') { await reconcileGoal(faulty.services, repair.goal); assert.equal((await repair.pool.query('select * from gg_test_turns')).rowCount, 2); }

      passed.push(`${fault}: structured feedback, stable operation identities and typed bounded outcome`); count++;
    } finally { await faulty.close(); await repair.close(); }
  }

  for (const choice of [0, 1]) {
    const semantic = await fixture(`semantic-${choice}`, ['same-task'], {});
    const selected = await binding({ ...semantic.config, workflowChoice: choice });

    try {
      await reconcileGoal(selected.services, semantic.goal);
      const turn = (await selected.pool.query("select payload from gg_test_turns where role='planner'")).rows[0].payload;
      const view = await selected.store.inspect(semantic.goal, 'caller');

      assert.equal(turn.catalog.workflows.length, 2);
      assert.notEqual(turn.catalog.workflows[0].notes, turn.catalog.workflows[1].notes);
      assert(turn.catalog.workflows.every((w: any) => w.context.length && w.requiredOutcomes.length && w.input.description && w.output.description));
      assert(equal(view.plan!.units[0].workflow, turn.catalog.workflows[choice].pin));
      assert.equal(turn.catalog.revision, digest(turn.catalog.workflows));
      const tampered = { ...selected.catalog, workflows: selected.catalog.workflows.map(w => ({ ...w })) };

      tampered.workflows[0].notes += ' altered';
      assert.throws(() => catalogContext(tampered), /revision/);
      await writeFile(join(semantic.directory, 'actual-planner-payload.json'), JSON.stringify(turn, null, 2));
      passed.push(`semantic alternative ${choice} selected from actual payload without hidden catalog access`); count++;
    } finally { await selected.close(); await semantic.close(); }
  }

  const uncertain = await fixture('uncertain', ['single'], {});

  try {
    const faulty = await binding({ ...uncertain.config, fault: 'uncertain-planner' });

    try { await recover(faulty.services); await recover(faulty.services); } finally { await faulty.pool.end(); }

    const turns = (await uncertain.pool.query('select * from gg_test_turns')).rows;

    check('uncertain inference never replayed; retained planning obligation stays due', () => { assert.equal(turns.length, 1); });
    assert.equal((await uncertain.store.due(10)).length, 1);
    await writeFile(join(uncertain.directory, 'uncertain-turns.json'), JSON.stringify(turns, null, 2));
  } finally { await uncertain.pool.end(); }

  await writeFile(join(evidence, 'summary.json'), JSON.stringify({ ok: true, count, passed, processes: processes.length, nativeDatabase: true,
    boundaries: ['deterministic turns below actual AgentInvocationService and AgentResult sealing; no native Pi transcript claim', 'isolated Git candidate delivery only, no production integration/push', 'provider is a durable test transport, not Actions'], databases }, null, 2));
  console.log(JSON.stringify({ ok: true, count, processes: processes.length, evidence }));
} finally {
  await writeFile(join(evidence, 'processes.json'), JSON.stringify(processes, null, 2));
  await admin.end();
}
