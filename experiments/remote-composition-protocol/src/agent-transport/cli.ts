import { capabilities, pins } from './probe.ts';
import { agentEnvironment } from './process.ts';
import { containedProbe } from './containment.ts';

const args = process.argv.slice(2);

if (args.length === 0) {
  console.log(JSON.stringify({ pins, capabilities, live: 'not run' }, null, 2));
} else if (args.length === 2 && args[0] === '--live' && ['claude', 'pi'].includes(args[1]!)) {
  try {
    const agent = args[1] as 'claude' | 'pi';
    const cwd = process.env.AGENT_PROBE_CWD;

    if (!cwd?.startsWith('/') || process.platform !== 'linux') throw Error('Invalid live admission');

    const env = { ...agentEnvironment(agent, process.env), AGENT_PROBE_CWD: cwd };
    const success = await containedProbe(new URL('./probe-worker.ts', import.meta.url), [agent], cwd, env,
      diagnostic => console.log(JSON.stringify({ agent, diagnostic })));

    if (!success) throw Error('Contained probe failed');

    console.log(JSON.stringify({ agent, pins, evidence: 'live smoke only; not tool/steering/queue qualification' }));
  } catch {
    console.error('Live probe failed; no provider output retained.');
    process.exitCode = 1;
  }
} else {
  console.error('Usage: tsx src/agent-transport/cli.ts [--live claude|pi]');
  process.exitCode = 2;
}
