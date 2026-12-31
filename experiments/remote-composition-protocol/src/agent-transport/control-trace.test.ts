import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { containedProbe } from './containment.js';
import type { ProbeDiagnostic } from './diagnostics.js';

const cases = [
  ['reinit-malformed', 'control-reject-reinit-uuid'], ['reinit-case-reused', 'control-reject-reinit-uuid'],
  ['reinit-terminal-reused', 'control-reject-reinit-uuid'],
  ['reinit-missing', 'control-reject-reinit-uuid'], ['reinit-stale', 'control-reject-reinit-uuid'],
  ['reinit-mixed', 'control-reject-reinit-session'], ['reinit-third', 'control-reject-repeat-init'],
  ['reinit-late', 'control-reject-repeat-init'], ['reinit-host-first', 'control-reject-repeat-init'],
  ['init-after-call', 'control-reject-repeat-init'], ['reinit-premature', 'control-reject-repeat-init'],
  ['reinit-only', 'control-stream-ended'], ['session', 'control-reject-session'],
  ['uuid', 'control-reject-uuid'], ['shape', 'control-reject-message-shape'],
  ['late-result', 'control-reject-late-result'], ['response', 'control-reject-response-content'],
  ['stream-failed', 'control-stream-failed'], ['stream-ended', 'control-stream-ended'],
  ['interrupt-failed', 'control-interrupt-failed'], ['close-failed', 'control-close-failed'],
  ['stream-failed-before-active', 'control-stream-failed'],
] as const;

test('actual supervisor receives fixed invariant/lifecycle labels and preserves failure for synthetic controls', async () => {
  for (const [mode, expected] of cases) {
    const events: ProbeDiagnostic[] = [];
    const success = await containedProbe(new URL('./control-trace-fixture.ts', import.meta.url), [mode], process.cwd(), {}, event => events.push(event), 10_000);

    assert.equal(success, false, mode);
    assert.ok(events.some(event => event.stage === expected), `${mode}: ${JSON.stringify(events)}`);
    assert.equal(events.at(-1)?.stage, 'prompt-failed');
    assert.ok(!events.some(event => event.stage === 'qualified'));
    assert.ok(!JSON.stringify(events).includes('SYNTHETIC_CONTROL_PRIVATE_SENTINEL'));
    assert.ok(events.every(event => Object.keys(event).every(key => key === 'stage' || key === 'failure')));

    if (!['interrupt-failed', 'stream-failed-before-active', 'reinit-premature'].includes(mode)) {
      const stages = events.map(event => event.stage);

      assert.ok(stages.indexOf('terminal') < stages.indexOf('continued'));
      assert.ok(stages.indexOf('continued') < stages.indexOf('control-input-sent'));
    }
  }
});

test('supervised continuation re-init qualifies only with all fresh acknowledgement evidence; no-repeat path preserved', async () => {
  for (const mode of ['success', 'reinit-success']) {
    const events: ProbeDiagnostic[] = [];
    const success = await containedProbe(new URL('./control-trace-fixture.ts', import.meta.url), [mode], process.cwd(), {}, event => events.push(event), 10_000);
    const stages = events.map(event => event.stage);

    assert.equal(success, true, mode);
    assert.equal(stages.filter(stage => stage === 'control-native-reinit').length, mode === 'success' ? 0 : 1);

    if (mode === 'reinit-success') {
      assert.ok(stages.indexOf('control-input-sent') < stages.indexOf('control-native-reinit'));
      assert.ok(stages.indexOf('control-native-reinit') < stages.indexOf('control-native-ack-call'));
    }

    assert.ok(stages.includes('fresh-ack'));
    assert.ok(stages.includes('control-native-ack-result'));
    assert.ok(stages.includes('qualified'));
    assert.ok(!JSON.stringify(events).includes('SYNTHETIC_CONTROL_PRIVATE_SENTINEL'));
  }
});

test('supervised successful control retains qualification; raw stdout/stderr and IPC extras never reach parent output', async () => {
  const supervisor = new URL('./containment.ts', import.meta.url).href;
  const fixture = new URL('./control-trace-fixture.ts', import.meta.url).href;
  const script = `import { containedProbe } from ${JSON.stringify(supervisor)};
    const ok = await containedProbe(new URL(${JSON.stringify(fixture)}), ['success'], process.cwd(), {}, event => console.log(JSON.stringify(event)));
    process.exitCode = ok ? 0 : 1;`;
  const child = spawn(process.execPath, ['--import', createRequire(import.meta.url).resolve('tsx/esm'), '--input-type=module', '--eval', script],
    { cwd: process.cwd(), env: {}, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';

  child.stdout.on('data', chunk => { stdout += String(chunk); });
  child.stderr.on('data', chunk => { stderr += String(chunk); });
  const code = await new Promise(resolve => child.once('close', resolve));

  assert.equal(code, 0);
  assert.equal(stderr, '');
  assert.ok(!stdout.includes('SYNTHETIC_CONTROL_PRIVATE_SENTINEL'));
  const events = stdout.trim().split('\n').map(line => JSON.parse(line));

  assert.ok(events.some(event => event.stage === 'qualified'));
  assert.ok(events.some(event => event.stage === 'control-native-ack-result'));
  assert.equal(events.at(-1).stage, 'control-close-completed');
  assert.ok(events.every(event => Object.keys(event).length === 1));
});
