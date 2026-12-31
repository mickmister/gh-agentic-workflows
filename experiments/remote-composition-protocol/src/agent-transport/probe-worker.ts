import { access, constants } from 'node:fs/promises';
import { classifyProbeFailure } from './probe-diagnostic.js';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { openProbe, ProbeError } from './probe.ts';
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

  if (selected === 'claude') {
    // ACP pins executable=process.execPath and defaults SDK to bundled cli.js.
    // Do not substitute the standalone native binary into this Node invocation.
    const sdkEntry = createRequire(entry).resolve('@anthropic-ai/claude-agent-sdk');

    await access(resolve(dirname(sdkEntry), 'cli.js'), constants.R_OK);
    await access(process.execPath, constants.X_OK);
  }

  // Share the worker process group so supervision can terminate the whole tree.
  const handle = spawnStdio(entry, [], cwd, agentEnvironment(selected, process.env), false);

  try {
    const probe = await openProbe({ transport: { kind: 'stdio', process: handle }, cwd, expectedResponse: 'PROBE_OK',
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
} catch (error) {
  // Probe failures already emitted their stage; setup failures still need a label.
  if (!(error instanceof ProbeError)) process.send?.({ stage: 'session-failed', failure: classifyProbeFailure(error) });

  process.exitCode = 1;
} finally {
  process.disconnect?.();
}
