import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { containedProbe, safeDiagnostic } from './containment.ts';
import type { ProbeDiagnostic } from './diagnostics.js';

const sentinel = 'SYNTHETIC_SDK_PRIVATE_SENTINEL';

async function capture(args: string[]) {
  const child = spawn(process.execPath, ['--import', createRequire(import.meta.url).resolve('tsx/esm'), ...args], {
    cwd: process.cwd(), env: {}, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';

  child.stdout.on('data', data => { output += String(data); });
  child.stderr.on('data', data => { output += String(data); });
  const code = await new Promise(resolve => child.once('close', resolve));

  return { code, output };
}

test('actual SDK malformed input and unknown IDs leak in control but not through isolated output boundary', async () => {
  const fixture = new URL('./sdk-output-fixture.ts', import.meta.url).pathname;
  const control = await capture([fixture]);

  assert.equal(control.code, 0);
  assert.ok(control.output.includes(sentinel), 'control must reach actual SDK logger');
  assert.ok(control.output.includes('Got response to unknown request'));
  assert.ok(control.output.includes('Error handling notification'));
  const module = new URL('./containment.ts', import.meta.url).href;
  const script = `import { containedProbe } from ${JSON.stringify(module)};
    const ok = await containedProbe(new URL(${JSON.stringify(new URL('./sdk-output-fixture.ts', import.meta.url).href)}), [], process.cwd(), {}, event => console.log(JSON.stringify(event)));
    process.exitCode = ok ? 0 : 1;`;
  const contained = await capture(['--input-type=module', '--eval', script]);

  assert.equal(contained.code, 0);
  assert.ok(contained.output.includes('session-ready'));
  assert.ok(!contained.output.includes(sentinel));
  assert.ok(!/Invalid message|unknown request|Error handling notification/.test(contained.output));
  assert.deepEqual(safeDiagnostic({ stage: 'prompt-failed', raw: sentinel, tool: sentinel }), { stage: 'prompt-failed' });
  assert.equal(safeDiagnostic({ stage: sentinel }), undefined);
});

test('supervisor expiry is independent of prompt failure before admission and after completed prompt', async () => {
  for (const mode of ['before-prompt', 'after-prompt']) {
    const events: ProbeDiagnostic[] = [];
    const success = await containedProbe(new URL('./supervisor-fixture.ts', import.meta.url), [mode], process.cwd(), {},
      event => events.push(event), 3_000);

    assert.equal(success, false);
    assert.deepEqual(events.at(-1), { stage: 'supervisor-failed', failure: 'supervisor-deadline' });
    assert.ok(!events.some(event => event.stage === 'prompt-failed'));
    assert.deepEqual(events.slice(0, -1).map(event => event.stage), mode === 'before-prompt'
      ? ['session-start'] : ['session-start', 'session-ready', 'prompt-start', 'prompt-completed', 'dispose']);
  }
});

test('isolated process failures return fixed boolean without exposing loader errors', async () => {
  assert.equal(await containedProbe(new URL('./nonexistent-private-entry.ts', import.meta.url), [], process.cwd(), {}, () => {}), false);
});
