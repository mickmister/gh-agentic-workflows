import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { agentEnvironment, spawnStdio } from './process.ts';
import { bounded, openProbe } from './probe.ts';

const entry = fileURLToPath(new URL('./stdio-fixture.ts', import.meta.url));

// This is an ordinary protocol fixture subprocess, never an agent.
test('actual stdio: cancel an in-flight turn and receive terminal cancelled outcome', async () => {
  const handle = spawnStdio(entry, [], process.cwd(), {});

  let started!: () => void;
  const inFlight = new Promise<void>((resolve) => { started = resolve; });
  const observed = {
    ...handle,
    stdout: (async function* () {
      for await (const chunk of handle.stdout) {
        if (chunk.includes('tool_call')) started();

        yield chunk;
      }
    })(),
  };

  try {
    const probe = await openProbe({ transport: { kind: 'stdio', process: observed }, cwd: '/fixture', deadlineMs: 3000 });
    const turn = probe.prompt('fixture');
    const outcome = turn.then((value) => value);

    void outcome.catch(() => undefined);

    await bounded(inFlight, 3000);
    await probe.cancel();
    assert.equal((await outcome).stopReason, 'cancelled');
    await probe.dispose();
    await probe.dispose();
    assert.notEqual(await handle.wait(), 0);
  } finally {
    await handle.kill();
  }
});

test('actual stdio: broken pipe error is observed, rejects writes and cleanup is idempotent', async () => {
  const handle = spawnStdio(entry, ['broken-pipe'], process.cwd(), {});

  try {
    const reader = handle.stdout[Symbol.asyncIterator]();

    assert.match(String((await bounded(reader.next(), 3000)).value), /READY/);
    await assert.rejects(handle.stdin.write('x'.repeat(1024 * 1024)), (error: unknown) => {
      assert.equal((error as NodeJS.ErrnoException).code, 'EPIPE');
      assert.equal((error as Error).message, 'Child stdin unavailable');

      return true;
    });
    await Promise.all([handle.kill(), handle.kill()]);
    await assert.rejects(handle.stdin.write('later'), /Child stdin unavailable/);
    assert.notEqual(await handle.wait(), 0);
  } finally {
    await handle.kill();
  }
});

const common = { PATH: '/bin', HOME: '/owned/home' };
const claude = { ...common, CLAUDE_CONFIG_DIR: '/owned/claude', CLAUDE_CODE_OAUTH_TOKEN: 'fixture-token' };
const pi = {
  ...common, PI_CODING_AGENT_DIR: '/owned/pi', PI_ACP_PI_COMMAND: '/owned/bin/pi',
  INFERENCE_BASE_URL: 'https://inference.invalid/v1', INFERENCE_API_KEY: 'fixture-key', GPT_MODEL: 'fixture-gpt',
};

test('per-agent environment allowlists exclude unrelated secrets and runtime injection', () => {
  const hostile = { NODE_OPTIONS: '--import=evil', ANTHROPIC_API_KEY: 'unrelated', AWS_SECRET_ACCESS_KEY: 'unrelated' };

  assert.deepEqual(agentEnvironment('claude', { ...pi, ...claude, ...hostile }), claude);
  assert.deepEqual(agentEnvironment('pi', { ...claude, ...pi, ...hostile }), { ...pi, PI_SKIP_VERSION_CHECK: '1' });
});

test('each required environment setting fails closed before spawn', () => {
  for (const [agent, source] of [['claude', claude], ['pi', pi]] as const) {
    for (const key of Object.keys(source)) {
      const missing: NodeJS.ProcessEnv = { ...source };

      delete missing[key];
      assert.throws(() => agentEnvironment(agent, missing), /Required configuration missing/);
    }
  }

  assert.throws(() => agentEnvironment('claude', { ...claude, HOME: 'relative' }), /absolute/);
  assert.throws(() => agentEnvironment('pi', { ...pi, INFERENCE_BASE_URL: 'https://user:password@host/v1' }), /embedded credentials/);
});
