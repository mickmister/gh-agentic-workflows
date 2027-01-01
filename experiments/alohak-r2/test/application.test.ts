import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localS3 } from '../.build/fixture/transport.js';
import { qualificationBase, validateApplicationConfiguration, validateScope, type HostOwnedScope, type ApplicationAction } from '../src/application-worker.js';
import { productionOptions } from '../src/cli-command.js';

const env = { AWS_ENDPOINT_URL_S3: `https://${'a'.repeat(32)}.r2.cloudflarestorage.com`, S3_CACHE_BUCKET: 'offline-bucket',
  AWS_DEFAULT_REGION: 'auto', AWS_ACCESS_KEY_ID: 'SYNTHETIC', AWS_SECRET_ACCESS_KEY: 'SYNTHETIC',
  ALOHAK_R2_CONDITIONAL_WRITES: 'QUALIFIED', ALOHAK_APPLICATION_PROVIDER: 'QUALIFIED',
  ALOHAK_APPLICATION_WRITE: 'I_ACCEPT_ISOLATED_TEST_WRITES', ALOHAK_APPLICATION_PREFIX: qualificationBase };

test('qualification preparation guards cannot authorize ordinary CLI qualification scope', () => {
  validateApplicationConfiguration(env);

  for (const patch of [{ ALOHAK_APPLICATION_PROVIDER: '' }, { ALOHAK_APPLICATION_WRITE: '' },
    { ALOHAK_APPLICATION_PREFIX: 'qualification/other/' }, { AWS_ENDPOINT_URL_S3: 'http://127.0.0.1' },
    { AWS_SECRET_ACCESS_KEY: '' }, { ALOHAK_R2_CONDITIONAL_WRITES: '' }]) {
    assert.throws(() => validateApplicationConfiguration({ ...env, ...patch }));
  }

  assert.throws(() => productionOptions({ ...env, ALOHAK_R2_PREFIX: qualificationBase }));
  assert.throws(() => validateScope({ prefix: qualificationBase, attempt: randomUUID(), ownership: 'host-reservation-acknowledged' }));
});

async function turn(endpoint: string, scope: HostOwnedScope, action: ApplicationAction): Promise<any> {
  const child = fork(new URL('./application-child.js', import.meta.url), [], { env: {}, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const timer = setTimeout(() => child.kill('SIGKILL'), 90_000);
  let message: any;

  try {
    const exit = new Promise<number | null>((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); });

    child.once('message', value => { message = value; });
    child.send({ endpoint, scope, action });
    assert.equal(await exit, 0);
    assert.equal(message?.ok, true);

    return message.result;
  } finally { clearTimeout(timer); }
}

test('offline application worker retains answer across exited fresh processes and verifies native history', { timeout: 240_000 }, async () => {
  const s3 = await localS3();
  const attempt = randomUUID();
  const scope: HostOwnedScope = { attempt, prefix: `${qualificationBase}${attempt}/`, ownership: 'host-reservation-acknowledged' };

  // The loopback host owns this fresh empty service. No cloud reservation/cleanup claimed.
  try {
    assert.equal((await turn(s3.endpoint, scope, { operation: 'run' })).status, 'paused');
    const review = await turn(s3.endpoint, scope, { operation: 'inspect' });
    const before = await turn(s3.endpoint, scope, { operation: 'snapshot' });

    assert.equal((await turn(s3.endpoint, scope, { operation: 'answer', review })).kind, 'delivered');
    const admitted = await turn(s3.endpoint, scope, { operation: 'snapshot' });

    assert.deepEqual(admitted.events, before.events);
    assert.ok(admitted.pending.signalDelivery);
    assert.equal(admitted.run.status, 'queued');
    // Admission process is reaped before recovery is launched.
    assert.equal((await turn(s3.endpoint, scope, { operation: 'recover' })).status, 'finished');
    const final = await turn(s3.endpoint, scope, { operation: 'snapshot' });

    assert.deepEqual(final.run.output, { release: 'synthetic-qualification', ready: true,
      answers: { checks: { tests: true, docs: true, rollback: true }, summary: 'Synthetic application qualification' } });
    assert.deepEqual(final.events.slice(0, before.events.length), before.events);
    assert.equal(final.pending, null);
    assert.equal(final.events.filter((e: any) => e.eventType === 'SIGNAL_RESOLVED').length, 1);
    assert.equal(final.events.filter((e: any) => e.eventType === 'RUN_FINISHED').length, 1);
    assert.ok(s3.attempts.length > 0);
    assert.ok(s3.attempts.every(a => (a.method === 'GET' || a.method === 'PUT') &&
      a.key.startsWith(scope.prefix) && a.key.length > scope.prefix.length));
    assert.ok([...s3.objects.keys()].every(key => key.startsWith(scope.prefix)));
  } finally { await s3.close(); }
});
