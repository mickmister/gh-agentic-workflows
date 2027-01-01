import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digest, qualify } from '../check.js';

export const reservationCases = {
  positive: ['', 'none', false, false],
  'conflicting-revision': ['', 'none', false, true],
  'other-workspace': ['', 'none', true, false],
  'independent-goals': ['PublishedOwnsAll', 'independent-goals', false, false],
  'pending-dispatch': ['PublishedBeforeExecution', 'pending-dispatch', false, false],
  'conflicting-ack': ['ExactReconciliation', 'conflicting-ack', false, false],
  'stale-admission': ['FreshAdmission', 'stale-admission', false, false],
  'timeout-release': ['ImmutableReservations', 'timeout-release', false, false],
} as const;

export type ReservationState = {
  records: number[][]; first: number[][]; confirmed: boolean[]; accepted: number[][]; published: boolean[];
  executed: boolean[]; plan: number[]; snapshot: number[]; dead: boolean[];
  recovered: boolean; rejected: boolean; conflictingRejected: boolean; reconciled: boolean; competingBlocked: boolean;
};
export type ReservationStep = { Node: { state: ReservationState }; Name: string };

export function checkReservations(root: string, output: string, name: keyof typeof reservationCases) {
  const lockSha256 = qualify(root);
  const [failure, mutation, workspace, revision] = reservationCases[name];
  const dir = join(output, name);

  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'Reservations.fizz');

  copyFileSync(join(dirname(fileURLToPath(import.meta.url)), 'Reservations.fizz'), file);
  writeFileSync(join(dir, 'case.cfg'), `MUTATION="${mutation}"\nOTHER_WORKSPACE=${workspace ? 'True' : 'False'}\nOTHER_REVISION=${revision ? 'True' : 'False'}`);
  const args = ['--preinit-hook-file', join(dir, 'case.cfg'), '--output-dir', join(dir, 'graph'), file];

  writeFileSync(join(dir, 'command.json'), JSON.stringify({ executable: join(root, 'fizz'), args }));
  const run = spawnSync(join(root, 'fizz'), args, { encoding: 'utf8', timeout: 90000, maxBuffer: 20e6 });
  const log = run.stdout + run.stderr;

  writeFileSync(join(dir, 'checker.log'), log);
  writeFileSync(join(dir, 'exit.json'), JSON.stringify({ status: run.status, signal: run.signal, error: run.error?.message }));
  assert(!run.error && !run.signal && !log.includes('Compilation failed'), `NativeCompleted:${name}`);
  let trace: ReservationStep[] = [];

  if (failure) {
    assert(log.includes('FAILED:') && log.includes(`Invariant:  ${failure}`), `NamedCounterexample:${name}\n${log}`);
    trace = JSON.parse(readFileSync(join(dir, 'graph/error-graph.json'), 'utf8')) as ReservationStep[];
    assert(trace.length > 1, 'NonemptyNativeWitness');
  } else {
    assert(run.status === 0 && log.includes('PASSED: Model checker completed successfully') && !log.includes('FAILED:'), `PositiveCompleted:${name}\n${log}`);
  }

  const summary = { name, lockSha256, modelSha256: digest(file), logSha256: digest(join(dir, 'checker.log')),
    expectedFailure: failure || null, status: run.status, states: Number(log.match(/Unique states: (\d+)/)?.[1] ?? 0),
    transitions: trace.length ? trace.length - 1 : null };

  writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary, null, 2));

  return { summary, trace };
}
