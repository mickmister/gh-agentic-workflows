import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { executeCommand, productionOptions } from '../src/cli-command.js';
import { createR2Runner } from '../src/runner.js';
import { localS3 } from '../.build/fixture/transport.js';

// Synthetic strings only. No environment credentials are read or inherited by tests.
const config = { AWS_ENDPOINT_URL_S3: `https://${'a'.repeat(32)}.r2.cloudflarestorage.com`,
  S3_CACHE_BUCKET: 'private-demo', AWS_DEFAULT_REGION: 'auto', AWS_ACCESS_KEY_ID: 'SYNTHETIC_ACCESS',
  AWS_SECRET_ACCESS_KEY: 'SYNTHETIC_SECRET', ALOHAK_R2_PREFIX: 'deployment/demo/', ALOHAK_R2_CONDITIONAL_WRITES: 'QUALIFIED' };

async function invoke(raw: string, factory: typeof createR2Runner, env: NodeJS.ProcessEnv = config) {
  let stdout = '';
  let stderr = '';
  const code = await executeCommand(raw, env, { stdout: text => { stdout += text; }, stderr: text => { stderr += text; } }, factory);

  return { code, stdout, stderr };
}

test('production config rejects unsafe endpoints, missing credentials and reserved namespaces before factory access', async () => {
  assert.equal(productionOptions(config).conditionalWrites, true);
  let calls = 0;

  const forbidden: typeof createR2Runner = () => {
    calls++;

    throw Error('must not construct');
  };

  for (const patch of [
    { AWS_ENDPOINT_URL_S3: 'http://127.0.0.1:1234' }, { AWS_ENDPOINT_URL_S3: 'https://example.com' },
    { AWS_ENDPOINT_URL_S3: `${config.AWS_ENDPOINT_URL_S3}/path` },
    { AWS_ENDPOINT_URL_S3: `${config.AWS_ENDPOINT_URL_S3}?secret=SYNTHETIC_SECRET` },
    { AWS_ENDPOINT_URL_S3: `https://user:SYNTHETIC_SECRET@${'a'.repeat(32)}.r2.cloudflarestorage.com` },
    { AWS_ENDPOINT_URL_S3: `${config.AWS_ENDPOINT_URL_S3}:444` },
    { AWS_ACCESS_KEY_ID: '' }, { AWS_SECRET_ACCESS_KEY: '' }, { AWS_DEFAULT_REGION: '' },
    { S3_CACHE_BUCKET: '' }, { ALOHAK_R2_PREFIX: 'test/' }, { ALOHAK_R2_PREFIX: 'qualification/demo/' },
    { ALOHAK_R2_PREFIX: '' }, { ALOHAK_R2_CONDITIONAL_WRITES: '' },
  ]) {
    assert.deepEqual(await invoke('{"operation":"status","runId":"demo"}', forbidden, { ...config, ...patch }),
      { code: 1, stdout: '', stderr: 'ALOHAK_CONFIG_INVALID\n' });
  }

  for (const raw of ['{', '[]', '{}', JSON.stringify({ operation: 'status', runId: 'demo', endpoint: 'http://127.0.0.1' }),
    JSON.stringify({ operation: 'run', workflowId: 'local-release', input: {} }), ' '.repeat(65_537)]) {
    assert.deepEqual(await invoke(raw, forbidden), { code: 1, stdout: '', stderr: 'ALOHAK_COMMAND_INVALID\n' });
  }

  assert.equal(calls, 0);

  const throwing: typeof createR2Runner = () => { throw Error(`SDK ${config.AWS_SECRET_ACCESS_KEY} ${config.AWS_ACCESS_KEY_ID}`); };

  assert.deepEqual(await invoke('{"operation":"status","runId":"demo"}', throwing),
    { code: 1, stdout: '', stderr: 'ALOHAK_OPERATION_FAILED\n' });
});

test('actual executable rejects stdin endpoint bypass without credentials or requests', async () => {
  const child = spawn(process.execPath, [new URL('../src/cli.js', import.meta.url).pathname], { env: {}, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';

  child.stdout.on('data', data => { stdout += data; });
  child.stderr.on('data', data => { stderr += data; });
  child.stdin.end('{"operation":"status","runId":"demo","endpoint":"http://127.0.0.1"}');
  const code = await new Promise<number | null>((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); });

  assert.equal(code, 1);
  assert.equal(stdout, '');
  assert.equal(stderr, 'ALOHAK_CONFIG_INVALID\n');
});

test('CLI commands run existing review through loopback only, retained stale answer fails privately', { timeout: 180_000 }, async () => {
  const s3 = await localS3();
  // Injection replaces connection options only, never command handling or production validation.
  const factory: typeof createR2Runner = () => createR2Runner({ bucket: 'bucket', prefix: 'test/', conditionalWrites: true,
    client: { endpoint: s3.endpoint, region: 'auto', forcePathStyle: true,
      credentials: { accessKeyId: 'LOCAL_ONLY', secretAccessKey: 'LOCAL_ONLY' } } });
  const call = (value: unknown) => invoke(JSON.stringify(value), factory);
  const runId = 'cli-review';

  try {
    const started = await call({ operation: 'run', runId, workflowId: 'local-release', input: { release: 'cli-release' } });

    assert.equal(started.code, 0);
    assert.equal(started.stderr, '');
    assert.equal(JSON.parse(started.stdout).status, 'paused');
    const pending = await call({ operation: 'inspect', runId });
    const review = JSON.parse(pending.stdout);

    assert.equal(review.form.title, 'Release cli-release checklist');
    const answers = { checks: ['tests', 'docs', 'rollback'], summary: 'CLI reviewed' };

    assert.deepEqual(await call({ operation: 'answer', review: { ...review, revision: review.revision - 1 }, answers }),
      { code: 1, stdout: '', stderr: 'ALOHAK_OPERATION_FAILED\n' });
    assert.deepEqual(await call({ operation: 'answer', review, answers }), { code: 0, stdout: '{"kind":"delivered"}\n', stderr: '' });
    assert.deepEqual(await call({ operation: 'answer', review, answers }), { code: 1, stdout: '', stderr: 'ALOHAK_OPERATION_FAILED\n' });
    const queued = await call({ operation: 'status', runId });

    assert.equal(JSON.parse(queued.stdout).status, 'queued');
    assert.equal((await call({ operation: 'recover', runId })).code, 0);
    const final = await call({ operation: 'status', runId });

    assert.deepEqual(JSON.parse(final.stdout).output, { release: 'cli-release', ready: true,
      answers: { checks: { tests: true, docs: true, rollback: true }, summary: 'CLI reviewed' } });
    assert.equal(final.stderr, '');
    const writes = s3.attempts.filter(a => a.method === 'PUT').length;

    assert.equal((await call({ operation: 'recover', runId })).code, 0);
    assert.equal(s3.attempts.filter(a => a.method === 'PUT').length, writes);
    const padded = ' '.repeat(100_000) + JSON.stringify({ operation: 'status', runId }) + ' '.repeat(100_000);

    assert.equal((await invoke(padded, factory)).code, 0);

    for (const operationFails of [false, true]) {
      const closeFails: typeof createR2Runner = options => {
        const runner = factory(options);

        return { ...runner, status: async id => {
          if (operationFails) throw Error(`SDK ${config.AWS_SECRET_ACCESS_KEY}`);

          return runner.status(id);
        }, close: () => { runner.close();

 throw Error(`close ${config.AWS_ACCESS_KEY_ID}`); } };
      };

      assert.deepEqual(await invoke(JSON.stringify({ operation: 'status', runId }), closeFails),
        { code: 1, stdout: '', stderr: 'ALOHAK_OPERATION_FAILED\n' });
    }

    s3.failGet();
    assert.deepEqual(await call({ operation: 'status', runId }), { code: 1, stdout: '', stderr: 'ALOHAK_OPERATION_FAILED\n' });
    console.log('CLI loopback requests', { get: s3.attempts.filter(a => a.method === 'GET').length, put: writes });
  } finally { await s3.close(); }
});
