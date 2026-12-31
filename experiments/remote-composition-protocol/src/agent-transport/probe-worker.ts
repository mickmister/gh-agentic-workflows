import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { openProbe } from './probe.ts';
import { agentEnvironment, spawnStdio } from './process.ts';

// Internal worker only. Its dependency output is discarded by containment.ts.
async function run() {
  const agent = process.argv[2];
  const cwd = process.env.AGENT_PROBE_CWD;

  if (!process.send || !cwd?.startsWith('/') || !['claude', 'pi'].includes(agent ?? '')) throw Error('Invalid worker admission');

  const selected = agent as 'claude' | 'pi';
  const require = createRequire(import.meta.url);
  const entry = selected === 'claude'
    ? resolve(dirname(require.resolve('@zed-industries/claude-code-acp/package.json')), 'dist/index.js')
    : resolve(dirname(require.resolve('pi-acp/package.json')), 'dist/index.js');
  // Share the worker process group so supervision can terminate the whole tree.
  const handle = spawnStdio(entry, [], cwd, agentEnvironment(selected, process.env), false);

  try {
    const probe = await openProbe({ transport: { kind: 'stdio', process: handle }, cwd,
      diagnostic: event => { process.send?.(event); } });

    try {
      await probe.prompt('Reply with PROBE_OK only. Do not use tools or access files.');
    } finally {
      await probe.dispose();
    }
  } finally {
    await handle.kill();
  }
}

try {
  await run();
} catch {
  process.exitCode = 1;
} finally {
  process.disconnect?.();
}
