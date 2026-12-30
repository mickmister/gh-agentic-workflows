import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { chmod, lstat, mkdtemp, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { sourceManifests } from './manifest.js';
import { beginProgress, captureProgress, progressStore, readProgress, renderProgress, safeTerminal } from './progress.js';
import { createLocalRunner } from './runner.js';

const execute = promisify(execFile);
const temp = () => mkdtemp(join(tmpdir(), 'local-progress-'));

test('real source handlers, IDs, versions and locations (not catalog guesses)', () => {
  const manifests = sourceManifests();

  assert.deepEqual(manifests.map(item => [item.id, item.version]), [['local-budget', 'v1'], ['local-release', 'v1']]);
  assert.deepEqual(manifests[1].operations.map(item => [item.kind, item.id]), [['step', 'prepare-review'], ['waitForEvent', 'release-review-v1']]);
  assert.ok(manifests[0].operations[0].line > 15);
  assert.match(manifests[0].files['workflows.ts'], /^[a-f0-9]{64}$/);
});

test('syntax parser follows imported ctx helper, flags loops/branches/dynamic, ignores callbacks/unrelated step, never evaluates', async () => {
  const dir = await temp();

  await writeFile(join(dir, 'helper.ts'), `throw Error('DO NOT EXECUTE');
export async function helper(context) { await context.approve({id: 'approval'}); await context.sleep(10); }
`);
  await writeFile(join(dir, 'workflows.ts'), `import { createWorkflow as workflow } from '@tanstack/workflow-core';
import { helper as assist } from './helper.js';
throw Error('DO NOT EXECUTE');
const other = unrelated.step('ignore');
const wf = workflow({id: 'fixture', version: 'v8'}).handler(async ctx => {
  await ctx.step('first', () => ctx.step('callback-ignore', () => {}));
  items.forEach(() => ctx.step('callback-ignore-too', () => {}));
  unrelated.step('ignore-too', () => {});
  for (const item of items) { await ctx.step(item.id, () => {}); }
  if (flag) await ctx.waitForEvent('ok', {id: 'wait'});
  await assist(ctx);
  await unknown(ctx);
});`);
  const [manifest] = sourceManifests(join(dir, 'workflows.ts'));

  assert.equal(manifest.id, 'fixture');
  assert.equal(manifest.version, 'v8');
  assert.deepEqual(manifest.operations.map(op => op.kind), ['step', 'step', 'waitForEvent', 'approve', 'sleep']);
  assert.ok(manifest.operations[1].scope.some(flag => flag.includes('loop')));
  assert.ok(manifest.operations[1].scope.some(flag => flag.includes('dynamic')));
  assert.ok(manifest.operations[2].scope.some(flag => flag.includes('conditional')));
  assert.equal(manifest.operations[3].file, 'helper.ts');
  assert.ok(manifest.files['helper.ts']);
  assert.ok(manifest.warnings.some(warning => warning.includes('Unsupported')));
});

test('native snapshot lifecycle is private, payload-free, preserved on answer and recovery; watch works despite owner lock', async () => {
  const home = await temp();
  const runner = createLocalRunner({ home });
  const runId = '../escape\x1b[2J';

  await runner.run('local-release', { release: 'PRIVATE_INPUT_SENTINEL' }, runId);
  const [paused] = await readProgress(home, runId);

  assert.equal(paused.status, 'paused');
  assert.deepEqual(paused.done, ['prepare-review']);
  assert.deepEqual(paused.waiting, ['release-review-v1']);
  assert.ok(paused.manifest);
  assert.equal(paused.evidence?.find(item => item.id === 'release-review-v1')?.humanGate, true);
  assert.equal(paused.evidence?.find(item => item.id === 'release-review-v1')?.questionCount, 2);
  const names = await readdir(join(home, 'progress'));

  assert.equal(names.length, 1);
  assert.match(names[0], /^[a-f0-9]{64}\.json$/);
  assert.equal((await lstat(join(home, 'progress', names[0]))).mode & 0o777, 0o600);
  assert.equal((await lstat(join(home, 'progress'))).mode & 0o777, 0o700);
  assert.ok(!(await readFile(join(home, 'progress', names[0]), 'utf8')).includes('PRIVATE_INPUT_SENTINEL'));
  await writeFile(join(home, 'owner.lock'), 'watch must not touch me', { mode: 0o600 });
  const result = await execute(process.execPath, ['--import', 'tsx', 'src/local-runner/index.ts', 'watch', runId, '--once'], {
    env: { ...process.env, ALOHAK_HOME: home }, timeout: 20000,
  });

  assert.match(result.stdout, /Waiting: release-review-v1/);
  assert.ok(!result.stdout.includes('\x1b'));
  assert.equal(await readFile(join(home, 'owner.lock'), 'utf8'), 'watch must not touch me');
  const { unlink } = await import('node:fs/promises');

  await unlink(join(home, 'owner.lock'));
  const [review] = await runner.inbox();

  await runner.answer(review, { checks: [], summary: 'PRIVATE_ANSWER_SENTINEL' });
  await runner.recover();
  const [completed] = await readProgress(home, runId);

  assert.equal(completed.status, 'finished');
  assert.deepEqual(completed.manifest, paused.manifest);
  assert.deepEqual(completed.done, ['prepare-review', 'release-review-v1']);
  assert.deepEqual(completed.waiting, []);
  assert.doesNotMatch(renderProgress([completed]), /Waiting:|Current:|Possible:/);
  const raw = await readFile(join(home, 'progress', names[0]), 'utf8');

  assert.ok(!raw.includes('PRIVATE_ANSWER_SENTINEL'));
  assert.ok(!raw.includes('PRIVATE_INPUT_SENTINEL'));
  assert.ok(!raw.includes('output'));
  assert.ok(!raw.includes('Which release checks'));
  assert.ok(!raw.includes('Release summary'));
});

test('refresh exits cleanly on Ctrl-C without acquiring a store lock or leaving a timer', async () => {
  const home = await temp();
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/local-runner/index.ts', 'watch'], {
    env: { ...process.env, ALOHAK_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let errors = '';
  let timer: ReturnType<typeof setTimeout>;
  const exited = new Promise<number | null>((resolve, reject) => {
    timer = setTimeout(() => { child.kill('SIGKILL'); reject(Error('watch did not exit')); }, 20000);
    child.once('error', reject);
    child.once('exit', code => resolve(code));
  });

  child.stderr.on('data', chunk => { errors += String(chunk); });
  child.stdout.once('data', chunk => { output += String(chunk); child.kill('SIGINT'); });

  try {
    assert.equal(await exited, 0, errors);
    assert.match(output, /No readable snapshots/);
    assert.deepEqual(await readdir(home), []);
  } finally { clearTimeout(timer!); child.kill('SIGKILL'); }
});

test('watch does not even load the workflow module', async () => {
  const guard = `import {registerHooks} from 'node:module';
    registerHooks({load(url, context, next) {
      if (url.includes('/local-runner/workflows.')) throw Error('workflow loaded');
      return next(url, context);
    }});`;
  const result = await execute(process.execPath, ['--import', 'tsx', '--import', `data:text/javascript,${encodeURIComponent(guard)}`,
    'src/local-runner/index.ts', 'watch', '--once'], { env: { ...process.env, ALOHAK_HOME: await temp() } });

  assert.match(result.stdout, /No readable snapshots/);
});

test('reader handles absent/corrupt/unsafe files and directories without creating home', async () => {
  const home = await temp();
  const absent = join(home, 'absent');

  assert.deepEqual(await readProgress(absent), []);
  await assert.rejects(lstat(absent));
  await beginProgress(home, 'one', 'local-budget');
  const [name] = await readdir(join(home, 'progress'));

  await writeFile(join(home, 'progress', name), '{invalid');
  assert.deepEqual(await readProgress(home), []);
  await beginProgress(home, 'one', 'local-budget');
  await chmod(join(home, 'progress', name), 0o644);
  assert.deepEqual(await readProgress(home), []);
  await chmod(join(home, 'progress'), 0o755);
  await assert.rejects(readProgress(home), /Unsafe/);
  const elsewhere = await temp();
  const linkHome = await temp();

  await symlink(elsewhere, join(linkHome, 'progress'));
  await beginProgress(linkHome, 'ignored', 'local-budget');
  assert.deepEqual(await readdir(elsewhere), []);
});

test('native store hook observes in-flight operations after successful writes, strips results and never recomputes missing source', async () => {
  const home = await temp();
  const events: { event: Record<string, unknown> }[] = [];
  const native = {
    appendEvents: async (args: { events: Record<string, unknown>[] }) => { events.push(...args.events.map(event => ({ event }))); },
    loadExecution: async () => ({ run: { runId: 'old', workflowId: 'local-budget', status: 'running' }, events }),
  };
  const store = progressStore(home, native as never);

  await store.appendEvents({ runId: 'old', expectedNextIndex: 0, events: [{ type: 'STEP_STARTED', stepId: 'sum-costs', ts: 1 }] });
  const [started] = await readProgress(home, 'old');

  assert.deepEqual(started.current, ['sum-costs']);
  assert.equal(started.manifest, null);
  await store.appendEvents({ runId: 'old', expectedNextIndex: 1, events: [{ type: 'STEP_FINISHED', stepId: 'sum-costs', result: 'SECRET', ts: 2 }] });
  await captureProgress(home, native as never, 'old');
  const [finished] = await readProgress(home, 'old');

  assert.deepEqual(finished.done, ['sum-costs']);
  assert.deepEqual(finished.current, []);
  assert.equal(finished.manifest, null);
  assert.ok(!JSON.stringify(finished).includes('SECRET'));
  assert.match(renderProgress([finished]), /no preserved start manifest/);
  assert.equal(safeTerminal('hello\r\n\x1b]0;attack\x07\u202e'), 'hello???]0;attack??');
});
