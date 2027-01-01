import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digest, qualify } from '../check.js';

const here = dirname(fileURLToPath(import.meta.url));

export const cases = {
  positive: '',
  'split-result-wake': 'ResultWakeTogether',
  'stale-pass': 'NewWakeRemainsDue',
  'duplicate-wake': 'ResultWakeTogether',
  'unfenced-generation': 'GenerationBound',
  'premature-join': 'JoinQualified',
} as const;

export function checkGoal(root: string, output: string, name: keyof typeof cases) {
  const lockSha256 = qualify(root);
  const dir = join(output, name);

  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'Goal.fizz');

  copyFileSync(join(here, 'Goal.fizz'), file);
  writeFileSync(join(dir, 'case.cfg'), `MUTATION="${name === 'positive' ? 'none' : name}"`);
  const args = ['--preinit-hook-file', join(dir, 'case.cfg'), '--output-dir', join(dir, 'graph'), file];

  writeFileSync(join(dir, 'command.json'), JSON.stringify({ executable: join(root, 'fizz'), args }));
  const run = spawnSync(join(root, 'fizz'), args, { encoding: 'utf8', timeout: 90000, maxBuffer: 20e6 });
  const log = run.stdout + run.stderr;

  writeFileSync(join(dir, 'checker.log'), log);
  writeFileSync(join(dir, 'exit.json'), JSON.stringify({ status: run.status, signal: run.signal, error: run.error?.message }));
  assert(!run.error && !run.signal && !log.includes('Compilation failed'), `NativeCompleted:${name}`);
  const failure = cases[name];

  if (failure) {
    assert(log.includes('FAILED:') && log.includes(`Invariant:  ${failure}`), `SpecificCounterexample:${name}\n${log}`);
    assert(log.includes('state:') && (log.includes('PublishQualified') || name === 'premature-join' && log.includes('Join')), `ReachableTrace:${name}`);
  } else {
    assert(run.status === 0 && log.includes('PASSED: Model checker completed successfully') && !log.includes('FAILED:'), `PositiveCompleted\n${log}`);
  }

  const summary = { name, lockSha256, modelSha256: digest(file), logSha256: digest(join(dir, 'checker.log')), expectedFailure: failure || null,
    status: run.status, states: Number(log.match(/Unique states: (\d+)/)?.[1] ?? 0),
    nodesSha256: failure ? null : digest(join(dir, 'graph/nodes_000000_of_000000.pb')) };

  writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary, null, 2));

  return summary;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [root, out, name] = process.argv.slice(2);

  assert(root && out && Object.hasOwn(cases, name), 'Usage: check.ts TOOL_ROOT PRIVATE_OUTPUT CASE');
  console.log(JSON.stringify(checkGoal(resolve(root), resolve(out), name as keyof typeof cases), null, 2));
}
