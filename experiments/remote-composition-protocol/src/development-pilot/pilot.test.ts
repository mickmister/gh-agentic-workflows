import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { createFixture } from './local.js';
import { runPilot } from './pilot.js';
import { runProcess } from './process.js';
import type { Transport, Turn } from './opencode.js';

async function setup() {
  const base = fileURLToPath(new URL('../../.pilot-private/', import.meta.url));

  await mkdir(base, { recursive: true, mode: 0o700 });
  const cwd = await mkdtemp(join(base, 'test-'));

  await createFixture(cwd);
  const records: { name: string; value: unknown }[] = [];

  const evidence = async (name: string, value: unknown) => { records.push({ name, value }); };

  return { cwd, records, evidence };
}

test('native workflow: separate roles, independent review, one repair, checks, main before interviews', async () => {
  const fixture = await setup();
  const turns: Turn[] = [];
  let implementations = 0;

  const transport: Transport = async turn => {
    turns.push(turn);
    assert.ok(turn.phase === 'interview' || !turn.prompt.includes('environment interview'));
    turn.onSession(turn.sessionId ?? `original-${turn.role}`);

    if (turn.phase === 'interview') {
      assert.ok(fixture.records.some(record => record.name === 'main-outcome'));
      assert.equal(turn.sessionId, `original-${turn.role}`);

      return 'Read-only fixture interview';
    }

    if (turn.role === 'implementer') {
      implementations++;
      await writeFile(join(fixture.cwd, 'answer.mjs'), `export const answer = () => ${implementations === 1 ? 0 : 42};\n`);
    }

    return JSON.stringify({ status: turn.role === 'implementer' ? 'implemented' : implementations === 1 ? 'changes_requested' : 'approved', summary: 'Fixture judgment' });
  };

  const result = await runPilot({ ...fixture, transport, timeoutMs: 2000 });

  assert.deepEqual(result.main, { ok: true, rounds: 2 });
  assert.equal(turns.length, 6);
  assert.equal(turns[2].sessionId, 'original-implementer');
  assert.ok(result.interviews.implementer?.ok && result.interviews.reviewer?.ok);
  const timeline = fixture.records.find(record => record.name === 'native-history')?.value;
  const history = JSON.stringify(timeline);

  for (const name of ['implement-round-1', 'checks-round-1', 'review-round-1', 'implement-round-2', 'checks-round-2', 'review-round-2']) assert.ok(history.includes(name), name);
});

test('malformed outcome still interviews available original session after capturing failure', async () => {
  const fixture = await setup();
  const phases: string[] = [];

  const transport: Transport = async turn => {
    phases.push(turn.phase);
    turn.onSession('failed-original');

    return turn.phase === 'main' ? 'not json' : 'interview';
  };

  const result = await runPilot({ ...fixture, transport, timeoutMs: 2000 });

  assert.equal(result.main.ok, false);
  assert.deepEqual(phases, ['main', 'interview']);
  assert.equal(result.interviews.implementer?.ok, true);
  assert.equal(result.interviews.reviewer, undefined);
  assert.ok(fixture.records.findIndex(record => record.name === 'main-outcome') < fixture.records.findIndex(record => record.name === 'implementer-interview-response'));
});

test('repair exhaustion and failing interview cannot rewrite captured main', async () => {
  const fixture = await setup();

  const transport: Transport = async turn => {
    turn.onSession(turn.sessionId ?? `exhaust-${turn.role}`);

    if (turn.phase === 'interview') throw Error('interview unavailable');

    return JSON.stringify({ status: turn.role === 'implementer' ? 'implemented' : 'changes_requested', summary: 'Still wrong' });
  };

  const result = await runPilot({ ...fixture, transport, timeoutMs: 2000 });

  assert.equal(result.main.ok, false);
  assert.equal(result.main.rounds, 2);
  assert.equal(result.interviews.implementer?.ok, false);
  assert.equal(result.interviews.reviewer?.ok, false);
});

test('cancellation captures failure then uses fresh bounded interview signal', async () => {
  const fixture = await setup();
  const controller = new AbortController();

  const transport: Transport = async turn => {
    turn.onSession('cancel-original');

    if (turn.phase === 'interview') {
      assert.equal(turn.signal.aborted, false);

      return 'interview after cancellation';
    }

    controller.abort();

    throw Error('cancelled');
  };

  const result = await runPilot({ ...fixture, transport, signal: controller.signal, timeoutMs: 2000 });

  assert.equal(result.main.ok, false);
  assert.equal(result.interviews.implementer?.ok, true);
});

test('host detects modified fixture checks', async () => {
  const fixture = await setup();

  const transport: Transport = async turn => {
    turn.onSession('tamper-original');

    if (turn.phase === 'interview') return 'interview';

    await writeFile(join(fixture.cwd, 'answer.test.mjs'), '');

    return JSON.stringify({ status: 'implemented', summary: 'Tampered' });
  };

  const result = await runPilot({ ...fixture, transport, timeoutMs: 2000 });

  assert.equal(result.main.ok, false);
  assert.match(result.main.error ?? '', /test modified/);
});

test('process adapter bounds timeout, cancellation, output and spawn errors', async () => {
  const fixture = await setup();

  await assert.rejects(runProcess(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { cwd: fixture.cwd, timeoutMs: 30 }), /timeout/);
  await assert.rejects(runProcess(process.execPath, ['-e', 'process.stdout.write("x".repeat(1100000))'], { cwd: fixture.cwd, timeoutMs: 2000 }), /output limit/);
  await assert.rejects(runProcess('missing-pilot-executable', [], { cwd: fixture.cwd, timeoutMs: 1000 }), /ENOENT/);
  const controller = new AbortController();

  controller.abort();
  await assert.rejects(runProcess(process.execPath, [], { cwd: fixture.cwd, timeoutMs: 1000, signal: controller.signal }), /cancelled/);
});
