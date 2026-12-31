import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CanaryDiagnostics } from './canary-diagnostics.js';
import { BashCanaryProtocol, messageEvents } from './native-bash-preflight.js';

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
