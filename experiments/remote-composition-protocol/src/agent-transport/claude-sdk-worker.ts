import { access, constants } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { SdkBoundary, sdkOptions, sdkTools, isolatedSdkRuntime, consumeSdkTurn } from './claude-sdk.js';

try {
  if (!process.send || process.argv[2] !== '--parent-approved-live') throw Error('Admission required');

  const options = sdkOptions(process.env);

  await access(options.pathToClaudeCodeExecutable!, constants.X_OK);
  const marker = randomBytes(32).toString('hex');
  const boundary = new SdkBoundary('author', marker, stage => {
    if (stage === 'sealed') process.send?.({ stage: 'prompt-completed' });

  });

  for (const phase of ['main', 'resume'] as const) {
    const id = randomUUID();

    boundary.begin(id, phase);
    process.send?.({ stage: 'prompt-start' });
    const stream = query({ prompt: `Submit phase ${phase} and marker ${marker} using submit_author. Then reply exactly PROBE_OK. No other tools.`, options: {
      ...isolatedSdkRuntime(options), ...(boundary.session ? { resume: boundary.session } : {}),
      mcpServers: { qualification: sdkTools(boundary, id) },
    } });

    try {
      await consumeSdkTurn(stream, boundary, id);
    } finally {
      stream.close();
    }
  }
} catch {
  process.send?.({ stage: 'prompt-failed', failure: 'unknown' });
  process.exitCode = 1;
} finally {
  process.disconnect?.();
}
