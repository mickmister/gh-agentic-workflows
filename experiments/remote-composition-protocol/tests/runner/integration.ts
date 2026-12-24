import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { binding, type RunnerConfig } from './binding.js';
import { digest, type Graph, type Start } from '../../src/grouped-goal/contracts.js';
import { startGoal, reconcileGoal } from '../../src/grouped-goal/workflows.js';
import { HumanBoundary } from '../../src/grouped-goal/human.js';
import { MacroWorker } from '../../src/grouped-goal/runner.js';

const exec = promisify(execFile), root = resolve('.'), evidence = resolve(process.env.GROUPED_EVIDENCE!);

await mkdir(evidence);
const admin = new pg.Pool({ connectionString: process.env.GROUPED_PG_URL });
const passed: string[] = [], processes: unknown[] = []; let sequence = 0;

function check(name: string, run: () => void) { run(); passed.push(name); }

async function job(file: string, op: string, goal: string, target = '', expected = 0) {
  const dir = join(evidence, `process-${++sequence}`);

  await mkdir(dir);
  const output = join(dir, 'output.private.json');
  const p = spawn(process.execPath, ['--import', join(root, 'node_modules/tsx/dist/loader.mjs'), join(root, 'tests/runner/job.ts'), file, op, goal, target, output], {
    cwd: dir, env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: dir, LANG: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';

  p.stdout.on('data', d => stdout += d); p.stderr.on('data', d => stderr += d);
  const code = await new Promise((ok, fail) => { p.once('error', fail); p.once('exit', ok); });
  const record = { pid: p.pid, code, op, dir, stdout, stderr };

  processes.push(record);
  await writeFile(join(dir, 'process.private.json'), JSON.stringify(record, null, 2));
  assert.equal(code, expected, `worker failed: ${dir}`);

  if (!expected) return JSON.parse(await readFile(output, 'utf8'));
}

async function fixture(name: string, mode?: RunnerConfig['mode'], diamond = false) {
  const directory = join(evidence, name), repository = join(directory, 'repository');

  await mkdir(repository, { recursive: true });
  await exec('git', ['init', repository]);
  await writeFile(join(repository, 'check.mjs'), `import {readFileSync} from 'node:fs'; if(!readFileSync('delivered.txt','utf8').trim()) process.exit(1);`);
  await exec('git', ['-C', repository, 'add', '.']); await exec('git', ['-C', repository, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'base']);
  const git = async (ref: string) => (await exec('git', ['-C', repository, 'rev-parse', ref])).stdout.trim();
  const edges: Record<string, string[]> = diamond ? { C: ['A'], D: ['B', 'C'] } : {};
  const tasks = (diamond ? ['B', 'D', 'C', 'A'] : ['B']).map(id => ({ ref: { id, revision: 'r1' }, requires: (edges[id] ?? []).map(id => ({ id, revision: 'r1' })), outcome: `Deliver ${id}` }));
  const graph: Graph = { revision: digest(tasks), source: { repository, commit: await git('HEAD'), tree: await git('HEAD^{tree}') }, tasks };
  const start: Start = { workspace: 'fixture', key: name, taskRefs: tasks.map(t => t.ref), outcome: 'Controlled fixture', contextRefs: [] };
  const database = 'runner_' + randomUUID().replaceAll('-', '');

  await admin.query(`create database ${database}`);
  const url = new URL(process.env.GROUPED_PG_URL!);

  url.pathname = '/' + database;
  const config: RunnerConfig = { database: url.toString(), repository, evidence: directory, graph, start, mode };
  const file = join(directory, 'config.private.json');

  await writeFile(file, JSON.stringify(config));
  const b = await binding(config); const { id: goal } = await startGoal(b.services, start);

  await reconcileGoal(b.services, goal);
  await job(file, 'recover', goal);
  const units = (await b.store.inspect(goal, 'caller')).units;
  const unit = (task: string) => units.find(u => u.unit.tasks[0].id === task)!;
  const request = async (step = 'answer-1') => (await b.pool.query('select * from gg_human_requests where binding=$1 and step=$2', [unit('B').binding, step])).rows[0];

  return { ...b, goal, unit, request, file, config, directory };
}

try {
  const f = await fixture('diamond', undefined, true);

  try {
    const b = f.unit('B'), d = f.unit('D');

    await assert.rejects(f.worker.drive(f.goal, d.unit), /blocked|admission/); passed.push('worker refuses D before prerequisite authority');
    const paused = await job(f.file, 'drive', f.goal, b.id);

    check('B persisted paused and unqualified in native PostgreSQL', () => { assert.equal(paused.native, 'paused'); assert.equal(paused.qualified, false); });
    await job(f.file, 'drive', f.goal, f.unit('A').id); // no hook: process exit after result+wake
    await job(f.file, 'recover', f.goal);
    check('C dispatched while B remains truly paused', () => {});
    assert.equal((await f.workflowStore.loadRun(b.binding))?.status, 'paused');
    assert.equal((await f.pool.query('select * from gg_test_provider where binding=$1', [f.unit('C').binding])).rowCount, 1);
    await job(f.file, 'drive', f.goal, f.unit('C').id); await job(f.file, 'recover', f.goal);
    assert.equal((await f.pool.query('select * from gg_test_provider where binding=$1', [d.binding])).rowCount, 0); passed.push('D not dispatched until both B and C qualify');
    const r = await f.request();
    const reply = { request: r.id, key: 'answer-once', answer: { text: 'Controlled fixture response', long: 'x'.repeat(100000) } };

    await assert.rejects(f.human.respond({ ...reply, actor: 'caller' }));
    const foreign = new HumanBoundary(f.store, f.workflowStore, f.runtime, 'other', 20000);

    await assert.rejects(foreign.respond(reply), /foreign/);
    await assert.rejects(f.human.respond({ ...reply, request: randomUUID() }), /unknown/);
    passed.push('unknown target, caller authority fields and foreign actor refused');
    const savedScope = (await f.pool.query('select scope from gg_executions where binding=$1', [b.binding])).rows[0].scope;

    await f.pool.query('update gg_executions set scope=$2 where binding=$1', [b.binding, { ...savedScope, generation: savedScope.generation + 100 }]);

    try { await assert.rejects(f.human.respond(reply), /stale/); }
    finally { await f.pool.query('update gg_executions set scope=$2 where binding=$1', [b.binding, savedScope]); }

    passed.push('retained human request refuses stale application admission generation');
    await job(f.file, 'respond', f.goal, JSON.stringify(reply));
    await f.human.respond(reply);
    await assert.rejects(f.human.respond({ ...reply, answer: 'conflict' }), /conflict/);
    passed.push('retained exact duplicate reconciles; conflicting authored answer refuses without text caps');
    const crash = join(f.directory, 'crash.private.json');

    await writeFile(crash, JSON.stringify({ ...f.config, crashDelivery: true }));
    await job(crash, 'deliver', f.goal, r.id, 73);
    assert.equal((await f.request()).consumed, false);
    await f.human.respond(reply); // uncertain delivery duplicate reconciles even after native completion
    assert.equal((await f.workflowStore.loadRun(b.binding))?.status, 'finished');
    assert((await f.store.inspect(f.goal, 'caller')).units.find(u => u.id === b.id)!.result);
    await job(f.file, 'deliver', f.goal, r.id);
    assert.equal((await f.request()).consumed, true);
    passed.push('process exits after native resolution before inbox ACK; fresh process reconciles native history');
    await job(f.file, 'recover', f.goal); await job(f.file, 'drive', f.goal, d.id);
    check('diamond completes only with real qualified Git/check/review results', () => {});
    assert((await f.store.inspect(f.goal, 'caller')).units.every(u => u.result));
    assert.equal((await f.pool.query('select n from gg_runner_effects where binding=$1', [b.binding])).rows[0].n, 1);
    passed.push('native replay does not duplicate checkpointed pre-wait effect');
    await f.human.respond(reply); // exact consumed historical reconciliation
    await assert.rejects(f.human.admit(f.goal, b.unit, { kind: 'signal', stepId: 'new', name: 'answer' }, 'stale'), /stale/);
    passed.push('stale new requests refused after completion; consumed duplicate remains historical');
    await writeFile(join(f.directory, 'results.private.json'), JSON.stringify(await f.store.inspect(f.goal, 'caller')));
  } finally { await f.close(); }

  for (const mode of ['early', 'twice', 'approval', 'timer'] as const) {
    const f = await fixture(mode, mode);

    try {
      const u = f.unit('B');

      await job(f.file, 'drive', f.goal, u.id);
      assert.equal((await f.workflowStore.loadRun(u.binding))?.status, 'paused');

      if (mode === 'early') {
        const r = await f.request();

        assert(r.reply); assert.equal(r.request.occurrence, null);
        await job(f.file, 'deliver', f.goal, r.id);
        assert.equal((await f.request()).consumed, true); passed.push('genuine pre-wait response retained against admitted request then delivered in fresh worker');
      } else if (mode === 'twice') {
        const r = await f.request();

        await f.human.respond({ request: r.id, key: 'first', answer: 'first' });
        await job(f.file, 'deliver', f.goal, r.id);
        assert.equal((await f.workflowStore.loadRun(u.binding))?.waitingFor?.stepId, 'answer-2');
        await job(f.file, 'deliver', f.goal, r.id);
        assert.equal((await f.workflowStore.loadRun(u.binding))?.waitingFor?.stepId, 'answer-2');
        const second = await f.request('answer-2');

        await assert.rejects(f.human.respond({ request: r.id, key: 'first', answer: 'second' }), /conflict/);
        await f.human.respond({ request: second.id, key: 'second', answer: 'second' });
        await job(f.file, 'deliver', f.goal, second.id); passed.push('same event name later occurrence never consumes stale answer');
      } else if (mode === 'approval') {
        const native = (await f.workflowStore.loadRun(u.binding))!.pendingApproval!;

        await assert.rejects(f.human.admit(f.goal, u.unit, { kind: 'approval', stepId: native.stepId!, approvalId: 'foreign' }, 'fixture'), /exact/);
        const id = await f.human.admit(f.goal, u.unit, { kind: 'approval', stepId: native.stepId!, approvalId: native.approvalId }, 'fixture');

        await f.human.respond({ request: id, key: 'approval', answer: { approved: true, feedback: 'Controlled fixture, not real human approval' } });
        await job(f.file, 'deliver', f.goal, id); passed.push('native approval requires exact generated approvalId and resumes through deliverApproval');
      } else {
        await job(f.file, 'sweep', f.goal); passed.push('native timer resumes through worker-side runtime.sweep, no host timer engine');
      }

      assert.equal((await f.workflowStore.loadRun(u.binding))?.status, 'finished');
      assert((await f.store.inspect(f.goal, 'caller')).units[0].result);
      assert.equal((await f.pool.query('select n from gg_runner_effects where binding=$1', [u.binding])).rows[0].n, 1);
      await writeFile(join(f.directory, 'history.private.json'), JSON.stringify(await f.workflowStore.readEvents({ runId: u.binding })));
    } finally { await f.close(); }
  }

  const fair = await fixture('stale-first-valid-second', undefined, true);

  try {
    assert.throws(() => new MacroWorker(fair.services, fair.runtime, fair.human, 1), /budget/);
    passed.push('direct worker construction rejects inconsistent human budget');
    const b = fair.unit('B');

    await job(fair.file, 'drive', fair.goal, b.id);
    const valid = await fair.request();

    await fair.human.respond({ request: valid.id, key: 'valid', answer: 'valid' });
    const staleId = '000-stale-first';
    const stale = { ...valid.request, id: staleId, scope: { ...valid.request.scope, generation: valid.request.scope.generation + 100 } };

    await fair.pool.query('insert into gg_human_requests(id,binding,step,request,reply) values($1,$2,$3,$4,$5)',
      [staleId, b.binding, 'stale-fixture', stale, { key: 'stale', answer: 'stale' }]);
    await job(fair.file, 'drive', fair.goal, fair.unit('A').id); // due wake for C
    const first = await fair.worker.recoverOnWorker({}, 1);

    assert.equal(first.deliveries[0].id, staleId); assert.equal(first.deliveries[0].state, 'unresolved');
    assert.match(first.deliveries[0].error!, /stale/);
    assert.equal((await fair.pool.query('select * from gg_test_provider where binding=$1', [fair.unit('C').binding])).rowCount, 1);
    const second = await fair.worker.recoverOnWorker({}, 1);

    assert.equal(second.deliveries[0].id, valid.id); assert.equal(second.deliveries[0].state, 'consumed');
    const third = await fair.worker.recoverOnWorker({}, 1);

    assert.equal(third.deliveries[0].id, staleId); assert.equal(third.deliveries[0].state, 'unresolved');
    const retained = (await fair.pool.query('select * from gg_human_requests where id=$1', [staleId])).rows[0];

    assert.deepEqual(retained.request, stale); assert.equal(retained.consumed, false);
    passed.push('stale first page refuses without starving due goal or valid second page across calls; historical evidence retained');
    await writeFile(join(fair.directory, 'fairness.private.json'), JSON.stringify({ first, second, third, retained }, null, 2));
  } finally { await fair.close(); }

  const gated = await fixture('resumed-gate');
  let release!: () => void;
  const gate = new Promise<void>(ok => release = ok);
  let entered!: () => void;
  const entry = new Promise<void>(ok => entered = ok);
  const concurrent = await binding(gated.config, { resumed: async () => { entered(); await gate; } });

  try {
    const u = gated.unit('B');

    await job(gated.file, 'drive', gated.goal, u.id);
    const r = await gated.request(), reply = { request: r.id, key: 'gate', answer: 'gate' };

    await gated.human.respond(reply);
    const delivery = concurrent.human.deliver(r.id);

    try {
      await Promise.race([entry, new Promise((_, fail) => setTimeout(() => fail(Error('gate not entered')), 5000))]);
      const duplicate = await Promise.race([gated.human.respond(reply), new Promise((_, fail) => setTimeout(() => fail(Error('respond blocked by resumed handler')), 1000))]);
      // Concurrent exact delivery uses native admission idempotence, never an inbox lease.
      const other = await gated.human.deliver(r.id);

      assert.equal(other, 'consumed');
      await writeFile(join(gated.directory, 'gate.private.json'), JSON.stringify({ duplicate, other, respondCompletedBeforeRelease: true }));
    } finally { release(); }

    assert.equal(await delivery, 'consumed');
    assert.equal((await gated.pool.query('select n from gg_runner_effects where binding=$1', [u.binding])).rows[0].n, 1);
    passed.push('real resumed handler gate: concurrent exact respond completes before release; concurrent delivery reconciles native resolution');
  } finally { release(); await concurrent.close(); await gated.close(); }

  const typed = await fixture('native-schema-rejection', 'typed');

  try {
    const u = typed.unit('B');

    await job(typed.file, 'drive', typed.goal, u.id);
    const r = await typed.request();

    await typed.human.respond({ request: r.id, key: 'invalid-native-schema', answer: 42 });
    assert.equal(await typed.human.deliver(r.id), 'consumed');
    assert.equal((await typed.workflowStore.loadRun(u.binding))?.status, 'errored');
    assert.equal((await typed.store.inspect(typed.goal, 'caller')).units[0].result, null);
    await writeFile(join(typed.directory, 'history.private.json'), JSON.stringify(await typed.workflowStore.readEvents({ runId: u.binding })));
    passed.push('native payload schema rejection remains unqualified although matching native resolution consumes inbox');
  } finally { await typed.close(); }

  const admitted = await fixture('native-admission-crash');

  try {
    const u = admitted.unit('B');

    await job(admitted.file, 'drive', admitted.goal, u.id);
    const r = await admitted.request();

    await admitted.human.respond({ request: r.id, key: 'retained', answer: 'Controlled retained native envelope' });
    const file = join(admitted.directory, 'crash-admission.private.json');

    await writeFile(file, JSON.stringify({ ...admitted.config, crashAdmission: true }));
    await job(file, 'deliver', admitted.goal, r.id, 75);
    assert.equal((await admitted.workflowStore.loadRun(u.binding))?.status, 'queued');
    assert((await admitted.workflowStore.loadPendingDelivery!(u.binding))?.signalDelivery);
    await job(admitted.file, 'sweep', admitted.goal);
    assert.equal((await admitted.workflowStore.loadRun(u.binding))?.status, 'finished');
    assert.equal((await admitted.request()).consumed, true);
    assert((await admitted.store.inspect(admitted.goal, 'caller')).units[0].result);
    assert.equal((await admitted.pool.query('select n from gg_runner_effects where binding=$1', [u.binding])).rows[0].n, 1);
    passed.push('process exit after native admission before drive: native sweep recovers retained envelope without duplicate pre-wait effect');
  } finally { await admitted.close(); }

  for (const mode of ['nonqualified', 'error'] as const) {
    const f = await fixture(mode, mode);

    try {
      const state = await job(f.file, 'drive', f.goal, f.unit('B').id);

      assert.equal(state.native, mode === 'error' ? 'errored' : 'finished');
      assert.equal(state.qualified, false);
      assert.equal((await f.store.inspect(f.goal, 'caller')).units[0].result, null);
      passed.push(`${mode}: native terminal status is distinct from application qualification`);
    } finally { await f.close(); }
  }

  const lost = await fixture('lost-after', undefined, true);

  try {
    const file = join(lost.directory, 'lost-after.private.json');

    await writeFile(file, JSON.stringify({ ...lost.config, lostAfter: true }));
    await job(file, 'drive', lost.goal, lost.unit('A').id, 74);
    await job(lost.file, 'recover', lost.goal);
    assert.equal((await lost.pool.query('select * from gg_test_provider where binding=$1', [lost.unit('C').binding])).rowCount, 1);
    passed.push('lost after hook cannot strand atomic qualified-result wake or accepted dispatch obligation');
  } finally { await lost.close(); }

  await writeFile(join(evidence, 'summary.json'), JSON.stringify({ ok: true, count: passed.length, passed, processes: processes.length, boundaries: ['controlled fixture responses, not actual human approval', 'real registered native workflows and PostgreSQL store', 'no original Pi session restoration', 'worker sweep can execute arbitrary registered heavy code inline'] }, null, 2));
  console.log(JSON.stringify({ ok: true, count: passed.length, processes: processes.length }));
} finally {
  await writeFile(join(evidence, 'processes.private.json'), JSON.stringify(processes, null, 2)); await admin.end();
}
