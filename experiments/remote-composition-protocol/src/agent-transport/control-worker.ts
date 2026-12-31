import { access, constants } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { sdkOptions, isolatedSdkRuntime } from './claude-sdk.js';
import { ControlInput, ControlProbe, controlTools } from './control-probe.js';

try {
  if (!process.send || process.argv[2] !== '--parent-approved-live') throw Error('Admission required');

  const options = sdkOptions(process.env);

  await access(options.pathToClaudeCodeExecutable!, constants.X_OK);
  const probe = new ControlProbe(randomBytes(32).toString('hex'), stage => process.send?.({ stage }));
  const input = new ControlInput();

  input.send({ type: 'user', session_id: '', parent_tool_use_id: null,
    message: { role: 'user', content: 'Call hold_active once and wait. No other tools.' } });
  const stream = query({ prompt: input, options: { ...isolatedSdkRuntime(options),
    allowedTools: ['mcp__control__hold_active', 'mcp__control__acknowledge_control'],
    mcpServers: { control: controlTools(probe) } } });
  let qualified = false;
  const interrupt = probe.active.then(async () => {
    probe.interruptSent();
    await stream.interrupt();
    probe.interruptAck();
  });

  // Attach immediately: an unsuccessful control must not become an unhandled rejection.
  void interrupt.catch(() => { input.end(); stream.close(); });

  try {
    for await (const message of stream) {
      const outcome = probe.observe(message);

      if (outcome === 'terminal') input.send(probe.continue());

      if (outcome === 'qualified') { qualified = true; input.end(); }
    }

    await interrupt;

    if (!qualified) throw Error('Unqualified');
  } finally {
    input.end();
    stream.close();
  }
} catch {
  process.send?.({ stage: 'prompt-failed', failure: 'unknown' });
  process.exitCode = 1;
} finally {
  process.disconnect?.();
}
