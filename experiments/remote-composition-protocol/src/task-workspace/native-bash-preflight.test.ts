import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { test } from 'node:test';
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
