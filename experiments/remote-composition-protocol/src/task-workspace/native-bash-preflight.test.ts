import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CanaryDiagnostics } from './canary-diagnostics.js';
import { containedWorker } from './canary-worker-host.js';
import { BashCanaryProtocol, classifyCanaryRequest, messageEvents } from './native-bash-preflight.js';

const request = { messages: [{ role: 'user', content: 'fixed probe' }] };
const result = (probe: BashCanaryProtocol, content: string) => ({ messages: [
  ...request.messages, { role: 'user', content: [{ type: 'tool_result', tool_use_id: probe.toolId, content }] },
] });

test('fixed probe executes real ordinary shell and cross-checks nonce receipt for present and absent synthetic env', async () => {
  const root = await mkdtemp('/tmp/native-canary-offline-');

  try {
    for (const present of [true, false]) {
      const probe = new BashCanaryProtocol(`${root}/${present}.json`);
      const response = probe.response(request);

      assert.equal(response.stop_reason, 'tool_use');
      assert.equal(probe.admit('Bash', { command: probe.command }), true);

      const env: Record<string, string> = { PATH: '/usr/bin:/bin', HOME: '/nonexistent' };

      if (present) env.CLAUDE_CODE_OAUTH_TOKEN = 'synthetic-offline-control';

      // Ordinary shell only: no SDK query, native CLI, HTTP listener or agent.
      const output = execFileSync('/bin/sh', ['-c', probe.command], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      const receipt = JSON.parse(await readFile(probe.receipt, 'utf8'));

      assert.equal(probe.acceptReceipt(receipt), present);
      assert.equal(probe.response(result(probe, output)).stop_reason, 'end_turn');
      assert.equal(probe.observed, present);
      assert.equal(probe.phase, 'done');
      assert.throws(() => probe.response(result(probe, output)));
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejected callback cannot be rescued by later valid real-shell evidence and successful terminal', async () => {
  const root = await mkdtemp('/tmp/canary-rejected-');
  const diagnostics = new CanaryDiagnostics();
  const probe = new BashCanaryProtocol(`${root}/receipt.json`);

  try {
    probe.response(request);
    assert.equal(diagnostics.permission(probe.admit('Bash', { command: 'env' })), false);
    assert.equal(diagnostics.permission(probe.admit('Bash', { command: probe.command })), true);

    const output = execFileSync('/bin/sh', ['-c', probe.command], {
      env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });

    probe.response(result(probe, output));
    assert.equal(probe.phase, 'done');
    assert.equal(probe.acceptReceipt(JSON.parse(await readFile(probe.receipt, 'utf8'))), probe.observed);
    diagnostics.mark('filesystemMatched');
    diagnostics.terminal(true);
    diagnostics.stage('cleanup');

    const receipt = diagnostics.outcome(probe.observed!);

    assert.equal(receipt.diagnostics.stage, 'permission-dispatch');
    assert.equal('probeFailed' in receipt, true);
    assert.equal('nativeBashRan' in receipt, false);
    const child = spawnSync(process.execPath, ['--import', fileURLToPath(new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url)),
      '--input-type=module', '--eval', `
        import { CanaryDiagnostics } from ${JSON.stringify(new URL('./canary-diagnostics.ts', import.meta.url).href)};
        const diagnostics = new CanaryDiagnostics();
        diagnostics.permission(false);
        diagnostics.permission(true);
        diagnostics.terminal(true);
        const receipt = diagnostics.outcome(false);
        console.log(JSON.stringify(receipt));
        if ('probeFailed' in receipt) process.exitCode = 1;
      `], { env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

    assert.equal(child.status, 1);
    assert.equal(child.stderr, '');
    assert.equal(JSON.parse(child.stdout).probeFailed, true);
    assert.equal(JSON.parse(child.stdout).diagnostics.stage, 'permission-dispatch');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('missing, duplicate and contradictory terminal results are irreversible failures', () => {
  for (const outcomes of [[], [false], [false, true], [true, false], [true, true]]) {
    const diagnostics = new CanaryDiagnostics();

    for (const success of outcomes) diagnostics.terminal(success);

    const receipt = diagnostics.outcome(false);

    assert.equal('probeFailed' in receipt, true);
    assert.equal(receipt.diagnostics.stage, 'native-result');
    assert.equal(diagnostics.failed, true);
    assert.equal('nativeBashRan' in diagnostics.outcome(false), false);
  }

  const accepted = new CanaryDiagnostics();

  accepted.terminal(true);
  assert.equal('nativeBashRan' in accepted.outcome(false), true);
});

test('protocol rejects early, stale, missing, replayed and arbitrary-command evidence', () => {
  const probe = new BashCanaryProtocol('/tmp/offline-receipt.json');

  assert.equal(probe.admit('Bash', { command: probe.command }), false);
  probe.response(request);
  assert.equal(probe.admit('Bash', { command: 'env' }), false);
  assert.equal(probe.admit('Read', { command: probe.command }), false);
  assert.equal(probe.admit('Bash', { command: probe.command, unexpected: true }), false);
  assert.equal(probe.admit('Bash', { command: probe.command }), true);
  assert.equal(probe.admit('Bash', { command: probe.command }), false);
  assert.throws(() => probe.acceptReceipt({ nonce: 'stale', present: true }));
  assert.throws(() => probe.acceptReceipt({ nonce: probe.nonce, present: 'true' }));
  assert.throws(() => probe.acceptReceipt({ nonce: probe.nonce, present: false, raw: 'unexpected' }));
  assert.throws(() => probe.response(request));
  assert.equal(probe.phase, 'failed');

  const fabricated = new BashCanaryProtocol('/tmp/other-receipt.json');

  fabricated.response(request);
  assert.throws(() => fabricated.response(result(fabricated, JSON.stringify({ nonce: fabricated.nonce, present: true }))));
});

test('diagnostics preserve first rejection through later callback and cleanup stages without retaining supplied payloads', () => {
  const diagnostics = new CanaryDiagnostics();
  const protocol = new BashCanaryProtocol('/tmp/offline-diagnostics.json');

  diagnostics.stage('protocol');

  try {
    protocol.response({ messages: 'synthetic-private-body' });
  } catch {
    diagnostics.fail();
  }

  diagnostics.stage('permission-dispatch');
  diagnostics.mark('permissionDispatched');
  diagnostics.fail();
  diagnostics.stage('cleanup');
  diagnostics.fail();

  const receipt = diagnostics.receipt();

  assert.equal(receipt.stage, 'protocol');
  assert.equal(receipt.permissionDispatched, true);
  assert.equal(receipt.permissionAdmitted, false);
  assert.equal(JSON.stringify(receipt).includes('synthetic-private-body'), false);
  assert.ok(Object.entries(receipt).every(([key, value]) => key === 'stage' || typeof value === 'boolean'));
});

test('actual canary entry point fails at guard with fixed diagnostics and empty stderr, without CLI launch', () => {
  const launcher = fileURLToPath(new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url));
  const script = fileURLToPath(new URL('./native-bash-preflight.ts', import.meta.url));
  const child = spawnSync(process.execPath, ['--import', launcher, script], {
    encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent' }, stdio: ['ignore', 'pipe', 'pipe'],
  });

  assert.equal(child.status, 1);
  assert.equal(child.stderr, '');

  const receipt = JSON.parse(child.stdout);

  assert.equal(receipt.probeFailed, true);
  assert.equal(receipt.realCredentialQualified, false);
  assert.equal(receipt.diagnostics.stage, 'guard');
  assert.ok(Object.entries(receipt.diagnostics).every(([key, value]) => key === 'stage' || value === false));
  assert.deepEqual(Object.keys(receipt).sort(), ['diagnostics', 'probeFailed', 'realCredentialQualified']);
});

test('known request categories never silently admit auxiliary or unknown traffic', () => {
  for (const [method, route, flag, accepted] of [
    ['POST', '/v1/messages?beta=true', 'endpointMessages', true],
    ['GET', '/v1/messages', 'endpointMessages', false],
    ['POST', '/v1/messages/count_tokens', 'endpointCountTokens', false],
    ['POST', '/api/event_logging/batch', 'endpointEventLogging', false],
    ['GET', '/api/oauth/usage', 'endpointOAuthUsage', false],
    ['DELETE', '/arbitrary-private-path', 'endpointUnknown', false],
  ] as const) {
    const diagnostics = new CanaryDiagnostics();

    assert.equal(classifyCanaryRequest(method, route, diagnostics), accepted);
    assert.equal(diagnostics.receipt()[flag], true);
    assert.equal(JSON.stringify(diagnostics.receipt()).includes(route), false);
  }
});

test('raw request targets reject normalization aliases and malformed queries', () => {
  for (const route of [
    '/unexpected/../v1/messages', '/aux/%2e%2e/v1/messages', '//other.invalid/v1/messages',
    'http://other.invalid/v1/messages', '/v1/./messages', '/v1/%6dessages', '/v1/messages/',
    '/v1/messages#fragment', '/v1/messages?bad=%', '/v1/messages?bad=%0x',
    '/v1/messages\n', '/v1/messages?beta=true\n', '/v1/messages?bad=space here', '/v1/messages?bad=\\r\\n', '/v1/messages?bad=\\\\', '',
  ]) {
    const diagnostics = new CanaryDiagnostics();

    assert.equal(classifyCanaryRequest('POST', route, diagnostics), false, JSON.stringify(route));
    assert.equal(diagnostics.receipt().endpointUnknown, true);
  }

  for (const route of ['/v1/messages', '/v1/messages?', '/v1/messages?beta=true&tag=a%20b']) {
    assert.equal(classifyCanaryRequest('POST', route, new CanaryDiagnostics()), true);
  }
});

test('IPC rejects coercible stages, merged keys, duplicates and exit disagreement through real child processes', async () => {
  const diagnostics = new CanaryDiagnostics();

  diagnostics.fail('guard');

  const valid = diagnostics.outcome(false);
  const merged = JSON.parse(JSON.stringify(valid));
  const keys = Object.keys(merged.diagnostics).sort().filter(key => key !== 'stage');

  merged.diagnostics[`${keys[0]},${keys[1]}`] = false;
  delete merged.diagnostics[keys[0]];
  delete merged.diagnostics[keys[1]];

  const cases = [
    { receipt: { ...valid, diagnostics: { ...valid.diagnostics, stage: ['guard'] } }, status: 1 },
    { receipt: { ...valid, diagnostics: { ...valid.diagnostics, stage: null } }, status: 1 },
    { receipt: merged, status: 1 },
    { receipt: { ...valid, diagnostics: { ...valid.diagnostics, methodPost: 0 } }, status: 1 },
    { receipt: { ...valid, diagnostics: { ...valid.diagnostics, extra: false } }, status: 1 },
    { receipt: { diagnostics: valid.diagnostics, 'probeFailed,realCredentialQualified': false }, status: 1 },
    { receipt: [valid], status: 1 },
    { receipt: { ...valid, probeFailed: 'true' }, status: 1 },
    { receipt: valid, status: 0 },
    { receipt: valid, status: 1, duplicate: true },
    { receipt: { nativeBashRan: true, syntheticOAuthPresent: false, realCredentialQualified: false,
      diagnostics: { ...valid.diagnostics, stage: 'complete' } }, status: 1 },
  ];

  for (const entry of cases) {
    const receipt = await containedWorker(['--eval', `
      process.send(${JSON.stringify(entry.receipt)});
      ${entry.duplicate ? `process.send(${JSON.stringify(entry.receipt)});` : ''}
      process.exitCode = ${entry.status};
    `], { PATH: '/usr/bin:/bin', HOME: '/nonexistent' });

    assert.equal(receipt.diagnostics.stage, 'worker-boundary');
    assert.equal('probeFailed' in receipt, true);
  }
});

test('valid success receipt survives real IPC with canonical field order', async () => {
  const diagnostics = new CanaryDiagnostics();

  diagnostics.terminal(true);

  const expected = diagnostics.outcome(false);
  const shuffled = Object.fromEntries(Object.entries(expected).reverse());
  const receipt = await containedWorker(['--eval', `process.send(${JSON.stringify(shuffled)});`], {
    PATH: '/usr/bin:/bin', HOME: '/nonexistent',
  });

  assert.deepEqual(receipt, expected);
  assert.equal(JSON.stringify(receipt), JSON.stringify(expected));
});

test('outer process captures only canonical receipt despite delayed worker stdout and stderr', () => {
  const diagnostics = new CanaryDiagnostics();

  diagnostics.fail('guard');

  const expected = diagnostics.outcome(false);
  const launcher = fileURLToPath(new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url));
  const host = new URL('./canary-worker-host.ts', import.meta.url).href;
  const worker = `process.send(${JSON.stringify(expected)}); setTimeout(() => {
    console.log('synthetic-delayed-stdout'); console.error('synthetic-delayed-stderr'); process.exitCode = 1;
  }, 30);`;
  const outer = spawnSync(process.execPath, ['--import', launcher, '--input-type=module', '--eval', `
    import { containedWorker } from ${JSON.stringify(host)};
    const receipt = await containedWorker(['--eval', ${JSON.stringify(worker)}], { PATH: '/usr/bin:/bin', HOME: '/nonexistent' });
    console.log(JSON.stringify(receipt));
    process.exitCode = 'probeFailed' in receipt ? 1 : 0;
  `], { env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  assert.equal(outer.status, 1);
  assert.equal(outer.stderr, '');
  assert.deepEqual(JSON.parse(outer.stdout), expected);
  assert.equal(outer.stdout, `${JSON.stringify(expected)}\n`);
});

test('contained worker discards real delayed stdout/stderr and rejects arbitrary IPC payloads', async () => {
  const diagnostics = new CanaryDiagnostics();

  diagnostics.fail('guard');

  const expected = diagnostics.outcome(false);
  const env = { PATH: '/usr/bin:/bin', HOME: '/nonexistent' };
  const receipt = await containedWorker(['--eval', `
    process.send(${JSON.stringify(expected)});
    setTimeout(() => { console.log('synthetic-raw-output'); console.error('synthetic-delayed-stderr'); process.exitCode=1; }, 20);
  `], env);

  assert.deepEqual(receipt, expected);

  const rejected = await containedWorker(['--eval', "process.send({raw:'synthetic-private-payload'});"], env);

  assert.equal((rejected.diagnostics as { stage: string }).stage, 'worker-boundary');
  assert.equal('probeFailed' in rejected, true);
  assert.equal(JSON.stringify(rejected).includes('synthetic-private-payload'), false);
});

test('stub SSE frames reconstruct a tool command without changing shell quoting', () => {
  const probe = new BashCanaryProtocol('/tmp/stream-receipt.json');
  const response = probe.response(request);
  const frames = messageEvents(response.content, response.stop_reason).trim().split('\n\n')
    .map(frame => JSON.parse(frame.split('\ndata: ')[1]));
  const delta = frames.find(frame => frame.type === 'content_block_delta');

  assert.deepEqual(JSON.parse(delta.delta.partial_json), { command: probe.command });
  assert.equal(frames[0].type, 'message_start');
  assert.equal(frames.at(-1).type, 'message_stop');
  assert.equal(frames.at(-2).delta.stop_reason, 'tool_use');
});
