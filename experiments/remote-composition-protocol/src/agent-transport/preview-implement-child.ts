import { requireNativeContainer } from '../task-workspace/preview-varlock-messages.js';

// Executed only by the guarded Varlock child. Never run on a worker/host.
try {
  await requireNativeContainer();
  const { runImplementTurn, implementReply } = await import('./preview-implement.js');
  const { query } = await import('@anthropic-ai/claude-agent-sdk');
  const result = await runImplementTurn(process.cwd(), query);

  process.stderr.write(JSON.stringify({ stage: 'implement', ...result }) + '\n');

  if (result.qualified) process.stdout.write(implementReply + '\n');
  else process.exitCode = 1;
} catch {
  process.stderr.write('{"stage":"implement","qualified":false}\n');
  process.exitCode = 1;
}
