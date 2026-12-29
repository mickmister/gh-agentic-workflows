import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openCodeTransport, type Evidence, type Transport } from './opencode.js';
import { runPilot } from './pilot.js';

import { fixtureTest } from './candidate.js';

export { fixtureTest } from './candidate.js';

export async function createFixture(directory: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(join(directory, 'answer.mjs'), 'export const answer = () => 0;\n', { mode: 0o600 });
  await writeFile(join(directory, 'answer.test.mjs'), fixtureTest, { mode: 0o600 });
}

async function main() {
  const live = process.argv.includes('--live');

  if (process.argv.some(arg => arg.startsWith('--') && !['--live', '--fixture'].includes(arg))) throw Error('Use --fixture (default) or --live');

  if (live && process.argv.includes('--fixture')) throw Error('Choose one mode');

  // Fixed package-local private destination; no externally supplied repository path.
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const base = join(root, '.pilot-private');

  await mkdir(base, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(join(base, 'run-'));
  const cwd = join(directory, 'fixture');

  await createFixture(cwd);
  let sequence = 0;

  const evidence: Evidence = async (name, value) => {
    await writeFile(join(directory, `${String(++sequence).padStart(3, '0')}-${name}.json`), JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx' });
  };

  const fixture: Transport = async turn => {
    turn.onSession(turn.sessionId ?? `fixture-${turn.role}`);

    if (turn.phase === 'interview') return 'Fixture only: no model or real environment assessment.';

    if (turn.role === 'implementer') await writeFile(join(cwd, 'answer.mjs'), 'export const answer = () => 42;\n');

    return JSON.stringify({ status: turn.role === 'implementer' ? 'implemented' : 'approved', summary: 'Deterministic fixture result, not agent judgment' });
  };

  const cancellation = new AbortController();
  const cancel = () => cancellation.abort();

  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);

  try {
    const result = await runPilot({ cwd, transport: live ? openCodeTransport(evidence) : fixture, evidence, signal: cancellation.signal });

    console.log(JSON.stringify({ mode: live ? 'live' : 'fixture', main: result.main, interviews: result.interviews, evidence: directory }));

    if (!result.main.ok || Object.values(result.interviews).some(interview => !interview.ok)) process.exitCode = 1;
  } finally {
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
