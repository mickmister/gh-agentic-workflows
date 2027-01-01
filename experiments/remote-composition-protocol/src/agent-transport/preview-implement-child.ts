import { requireNativeContainer } from '../task-workspace/preview-varlock-messages.js';

// Executed only by the guarded Varlock child. Never run on a worker/host.
try {
  await requireNativeContainer();
  const { readFile, writeFile } = await import('node:fs/promises');
  const { runImplementTurn, implementReply, implementContractSchema } = await import('./preview-implement.js');
  const { query } = await import('@anthropic-ai/claude-agent-sdk');
  let submitted: unknown;
  const contract = process.env.PREVIEW_IMPLEMENT_CONTRACT ? implementContractSchema.parse(JSON.parse(await readFile(process.env.PREVIEW_IMPLEMENT_CONTRACT, 'utf8'))) : undefined;
  const result = await runImplementTurn(contract?.work.cwd ?? process.cwd(), query, contract, changes => { submitted = changes; });

  if (contract && result.qualified && submitted && process.env.PREVIEW_IMPLEMENT_RESULT) await writeFile(process.env.PREVIEW_IMPLEMENT_RESULT, JSON.stringify(submitted), { mode: 0o600 });

  process.stderr.write(JSON.stringify({ stage: 'implement', ...result }) + '\n');

  if (result.qualified) process.stdout.write(implementReply + '\n');
  else process.exitCode = 1;
} catch {
  process.stderr.write('{"stage":"implement","qualified":false}\n');
  process.exitCode = 1;
}
