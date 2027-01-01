import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MODELS, openCodeTransport, type Turn } from './opencode.js';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

async function directory() {
  const base = fileURLToPath(new URL('../../.pilot-private/', import.meta.url));

  await mkdir(base, { recursive: true, mode: 0o700 });

  return mkdtemp(join(base, 'adapter-'));
}

test('CLI adapter JSONL session observation, resume args and read-only interview permissions', async () => {
  const ids: string[] = [];
  const turn: Turn = { role: 'reviewer', phase: 'interview', prompt: 'read only', cwd: await directory(), sessionId: 'original',
    signal: new AbortController().signal, timeoutMs: 50, onSession: id => { ids.push(id); } };
  const transport = openCodeTransport(async () => {}, async (command, args, options) => {
    assert.equal(command, 'opencode');
    assert.deepEqual(args, ['run', '--format', 'json', '--model', 'openai/gpt-6.3-astra', '--pure', '--agent', 'reviewer', '--session', 'original', 'read only']);
    const config = JSON.parse(options.env!.OPENCODE_CONFIG_CONTENT!);

    assert.deepEqual(Object.keys(options.env!).sort(), ['HOME', 'LANG', 'OPENCODE_CONFIG_CONTENT', 'PATH', 'TZ', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME']);
    assert.ok(options.env!.HOME!.startsWith(turn.cwd));
    assert.equal(config.permission.edit, 'deny');
    assert.equal(config.permission['*'], 'deny');
    options.onStdout?.('{"type":"step_start","sessionID":"original"}\n');
    assert.deepEqual(ids, ['original']);

    return { code: 0, stderr: '', stdout: '{"type":"text","sessionID":"original","part":{"text":"interview"}}\n' };
  });

  assert.equal(await transport(turn), 'interview');
});

test('all roles and phases retain fixed models, pure mode and isolated per-role HOME', async () => {
  const cwd = await directory();
  const homes = new Map<string, string>();
  const transport = openCodeTransport(async () => {}, async (_command, args, options) => {
    const role = args.includes(MODELS.implementer) ? 'implementer' : 'reviewer';
    const home = options.env!.HOME!;

    assert.ok(args.includes('--pure'));
    assert.equal(args[args.indexOf('--agent') + 1], role);
    const profiles = JSON.parse(options.env!.OPENCODE_CONFIG_CONTENT!).agent;

    assert.deepEqual(Object.keys(profiles), [role]);
    assert.match(profiles[role].prompt, role === 'implementer' ? /Implement the requested/ : /Independently review/);
    assert.equal(args[args.indexOf('--model') + 1], MODELS[role]);

    if (homes.has(role)) assert.equal(home, homes.get(role));

    homes.set(role, home);

    return { code: 0, stderr: '', stdout: JSON.stringify({ type: 'text', sessionID: `original-${role}`, part: { text: 'fixture' } }) + '\n' };
  });

  for (const role of ['implementer', 'reviewer'] as const) {
    for (const phase of ['main', 'main', 'interview'] as const) {
      await transport({ role, phase, cwd, prompt: 'fixture', sessionId: phase === 'interview' ? `original-${role}` : undefined,
        signal: new AbortController().signal, timeoutMs: 100, onSession: () => {} });
    }
  }

  assert.notEqual(homes.get('implementer'), homes.get('reviewer'));
});

test('session observed before process failure remains available for mandatory follow-up', async () => {
  let session: string | undefined;
  const transport = openCodeTransport(async () => {}, async (_command, args, options) => {
    assert.ok(args.includes('openai/gpt-6.1-sol'));
    assert.ok(args.includes('--pure'));
    options.onStdout?.('{"type":"step_start","sessionID":"failed-original"}\n');

    throw Error('process timeout');
  });

  await assert.rejects(transport({ role: 'implementer', phase: 'main', prompt: 'fixture', cwd: await directory(),
    timeoutMs: 20, signal: new AbortController().signal, onSession: id => { session = id; } }), /timeout/);
  assert.equal(session, 'failed-original');
});
