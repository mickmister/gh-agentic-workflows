import { containedProbe } from './containment.js';
import { sdkOptions } from './claude-sdk.js';

try {
  if (process.argv.slice(2).join(' ') !== '--parent-approved-live') throw Error('Admission required');

  const options = sdkOptions(process.env);
  const env = { ...options.env, CLAUDE_SDK_CWD: options.cwd!, CLAUDE_NATIVE_EXECUTABLE: options.pathToClaudeCodeExecutable! } as Record<string, string>;
  const success = await containedProbe(new URL('./control-worker.ts', import.meta.url), ['--parent-approved-live'], options.cwd!, env,
    event => console.log(JSON.stringify(event)), 90_000);

  if (!success) process.exitCode = 1;
} catch {
  console.error('Active-turn control qualification failed.');
  process.exitCode = 1;
}
