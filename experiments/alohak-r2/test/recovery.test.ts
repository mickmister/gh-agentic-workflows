import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { realpath, readFile } from 'node:fs/promises';
import { localS3 } from '../.build/fixture/transport.js';

async function turn(endpoint: string, operation: string, args = {}, expectedExit = 0) {
  const child = spawn(process.execPath, [new URL('./worker.js', import.meta.url).pathname, endpoint, operation, JSON.stringify(args)], {
    env: { PATH: process.env.PATH }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';

  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const timer = setTimeout(() => child.kill('SIGKILL'), 45_000);

  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('exit', resolve);
      child.once('error', reject);
    });

    assert.equal(code, expectedExit, `${operation}: ${stderr} ${stdout}`);

    return JSON.parse(stdout);
  } finally { clearTimeout(timer); }
}

test('consumer and packaged adapter resolve official core/runtime without fork overrides', async () => {
  const require = createRequire(import.meta.url);
  const adapter = import.meta.resolve('@candidate/workflow-store-s3');

  for (const req of [require, createRequire(adapter)]) {
    for (const [name, version] of [['workflow-core', '0.0.5'], ['workflow-runtime', '0.0.4']]) {
      const resolved = await realpath(req.resolve(`@tanstack/${name}`));
      const pkg = JSON.parse(await readFile(new URL('../package.json', `file://${resolved}`), 'utf8'));

      assert.equal(pkg.version, version);
      assert.ok(resolved.includes('/experiments/alohak-r2/node_modules/.pnpm/'), resolved);
    }
  }
});

test('real existing release review: fresh-process admission, restart and persisted native result', { timeout: 150_000 }, async () => {
  const s3 = await localS3();
  const answers = { checks: ['tests', 'docs', 'rollback'], summary: 'Release reviewed', checks_docs_more_info: 'Read the README' };

  try {
    assert.equal((await turn(s3.endpoint, 'invalid-run', {}, 1)).ok, false);
    assert.match((await turn(s3.endpoint, 'missing', {}, 1)).error, /Unknown run/);
    assert.equal((await turn(s3.endpoint, 'run')).result.status, 'paused');
    const review = (await turn(s3.endpoint, 'inspect')).result;

    assert.equal(review.workflowId, 'local-release');
    assert.equal(review.form.title, 'Release 1.2.3 checklist');

    async function duplicateCreationDoesNotMutate() {
      const run = (await turn(s3.endpoint, 'status')).result;
      const history = (await turn(s3.endpoint, 'history')).result;
      const objects = [...s3.objects.entries()].map(([key, object]) => [key, { ...object }]);
      const writes = s3.attempts.filter(a => a.method !== 'GET').length;

      for (const operation of ['duplicate-release', 'duplicate-budget']) {
        assert.match((await turn(s3.endpoint, operation, {}, 1)).error, /Run ID already exists; use recover explicitly/);
        assert.deepEqual((await turn(s3.endpoint, 'status')).result, run);
        assert.deepEqual((await turn(s3.endpoint, 'history')).result, history);
        // ETag and full object bytes catch mutations beyond the public history/state.
        assert.deepEqual([...s3.objects.entries()], objects);
        assert.equal(s3.attempts.filter(a => a.method !== 'GET').length, writes);
      }
    }

    await duplicateCreationDoesNotMutate();
    const before = (await turn(s3.endpoint, 'history')).result.events;

    for (const patch of [{ workflowId: 'local-budget' }, { workflowVersion: 'v0' }, { stepId: 'wrong' }, { name: 'wrong' }, { revision: review.revision - 1 }]) {
      assert.match((await turn(s3.endpoint, 'answer', { review, patch, answers }, 1)).error, /Stale/);
    }

    assert.equal((await turn(s3.endpoint, 'answer', { review, answers: { checks: ['unknown'], summary: 'x' } }, 1)).ok, false);
    assert.equal((await turn(s3.endpoint, 'answer', { review, answers: { checks: [] } }, 1)).ok, false);
    assert.deepEqual((await turn(s3.endpoint, 'history')).result.events, before);
    assert.equal((await turn(s3.endpoint, 'answer', { review, answers })).result.kind, 'delivered');
    // The admitting process has exited and never drove a worker.
    const admitted = (await turn(s3.endpoint, 'history')).result;

    assert.ok(admitted.pending.signalDelivery);
    assert.equal(admitted.events.filter((e: { eventType: string }) => e.eventType === 'SIGNAL_RESOLVED').length, 0);
    assert.match((await turn(s3.endpoint, 'answer', { review, answers }, 1)).error, /Stale or already answered review/);
    // Duplicate creation must neither consume an admitted answer nor claim/drive this run.
    await duplicateCreationDoesNotMutate();
    s3.interruptResolution();
    assert.equal((await turn(s3.endpoint, 'recover', {}, 1)).ok, false);
    const interrupted = (await turn(s3.endpoint, 'history')).result;

    assert.deepEqual(interrupted.pending, admitted.pending);
    assert.deepEqual(interrupted.events.slice(0, before.length), before);
    assert.equal((await turn(s3.endpoint, 'recover')).result.status, 'finished');
    const final = (await turn(s3.endpoint, 'status')).result;

    assert.deepEqual(final.output, { release: '1.2.3', ready: true, answers: {
      checks: { tests: true, docs: true, rollback: true }, summary: 'Release reviewed', checks_docs_more_info: 'Read the README',
    } });
    const history = (await turn(s3.endpoint, 'history')).result;

    assert.equal(history.pending, null);
    assert.deepEqual(history.events.slice(0, before.length), before);
    assert.equal(history.events.filter((e: { eventType: string }) => e.eventType === 'SIGNAL_RESOLVED').length, 1);
    assert.equal(history.events.filter((e: { eventType: string }) => e.eventType === 'RUN_FINISHED').length, 1);
    await duplicateCreationDoesNotMutate();
    assert.match((await turn(s3.endpoint, 'answer', { review, answers }, 1)).error, /Stale or already answered review/);
    assert.equal((await turn(s3.endpoint, 'recover')).result.status, 'finished');
    assert.deepEqual((await turn(s3.endpoint, 'history')).result, history);
    console.log('Loopback actual requests', { get: s3.attempts.filter(a => a.method === 'GET').length, put: s3.attempts.filter(a => a.method === 'PUT').length });
  } finally { await s3.close(); }
});
