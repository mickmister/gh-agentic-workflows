import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { capabilities, openProbe, pins } from './probe.ts';
import { agentEnvironment, spawnStdio } from './process.ts';

const args = process.argv.slice(2);

if (args.length === 0) {
  console.log(JSON.stringify({ pins, capabilities, live: 'not run' }, null, 2));
} else if (args.length === 2 && args[0] === '--live' && ['claude', 'pi'].includes(args[1]!)) {
  await live(args[1] as 'claude' | 'pi');
} else {
  console.error('Usage: tsx src/agent-transport/cli.ts [--live claude|pi]');
  process.exitCode = 2;
}

async function live(agent: 'claude' | 'pi') {
  // The parent must explicitly supply an owned empty cwd and isolated HOME/config.
  const cwd = process.env.AGENT_PROBE_CWD;

  if (!cwd || !cwd.startsWith('/') || process.platform !== 'linux') {
    throw new Error('Live probe requires Linux and absolute AGENT_PROBE_CWD');
  }

  const require = createRequire(import.meta.url);
  const entry = agent === 'claude'
    ? resolve(dirname(require.resolve('@zed-industries/claude-code-acp/package.json')), 'dist/index.js')
    : resolve(dirname(require.resolve('pi-acp/package.json')), 'dist/index.js');
  const env = agentEnvironment(agent, process.env);
  const handle = spawnStdio(entry, [], cwd, env);
  const kill = () => handle.kill();

  const stop = () => { process.exitCode = 1; void kill().catch(() => undefined); };

  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  try {
    const probe = await openProbe({ transport: { kind: 'stdio', process: handle }, cwd });

    try {
      const result = await probe.prompt('Reply with PROBE_OK only. Do not use tools or access files.');

      console.log(JSON.stringify({ agent, pins, evidence: 'live smoke only; not tool/steering/queue qualification', result }));
    } finally {
      await probe.dispose();
    }
  } catch {
    console.error('Live probe failed; no provider output retained.');
    process.exitCode = 1;
  } finally {
    await kill();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
