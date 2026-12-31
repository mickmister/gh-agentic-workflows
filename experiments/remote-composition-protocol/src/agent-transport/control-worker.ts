import { access, constants } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { sdkOptions, isolatedSdkRuntime } from './claude-sdk.js';
import { ControlInput, ControlProbe, controlTools, type ControlStage } from './control-probe.js';
import { runControl } from './control-run.js';

const emit = (stage: ControlStage) => { process.send?.({ stage }); };

let setup = true;

try {
  if (!process.send || process.argv[2] !== '--parent-approved-live') throw Error('Admission required');

  emit('control-worker-start');
  const options = sdkOptions(process.env);

  await access(options.pathToClaudeCodeExecutable!, constants.X_OK);
  const probe = new ControlProbe(randomBytes(32).toString('hex'), emit);
  const input = new ControlInput();

  input.send({ type: 'user', session_id: '', parent_tool_use_id: null,
    message: { role: 'user', content: 'Call hold_active once and wait. No other tools.' } });
  const stream = query({ prompt: input, options: { ...isolatedSdkRuntime(options),
    allowedTools: ['mcp__control__hold_active', 'mcp__control__acknowledge_control'],
    canUseTool: async () => { emit('control-permission-denied');

 return { behavior: 'deny', message: 'Not admitted' }; },
    mcpServers: { control: controlTools(probe) } } });

  setup = false;
  await runControl(stream, probe, input, emit);
} catch {
  if (setup) emit('control-setup-failed');

  process.send?.({ stage: 'prompt-failed', failure: 'unknown' });
  process.exitCode = 1;
} finally {
  process.disconnect?.();
}
