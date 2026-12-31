import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { checkReservations, reservationCases, type ReservationState } from './reservation-check.js';

const root = process.env.MODEL_TOOL_ROOT;
const output = process.env.MODEL_PROOF;

assert(root && output, 'Require pinned MODEL_TOOL_ROOT and private MODEL_PROOF');

// Inspect real native witnesses for the fault cause, not a second state reducer.
const causes: Record<string, (states: ReservationState[]) => boolean> = {
  'independent-goals': ss => ss.at(-1)!.published.some((p, g) => p && !ss.at(-1)!.confirmed[g === 0 ? 0 : 2]),
  'pending-dispatch': ss => ss.at(-1)!.executed[0] && !ss.at(-1)!.published[0]
    && ss.at(-1)!.records[1].length === 3 && ss.at(-1)!.records[0].length === 0,
  'conflicting-ack': ss => ss.at(-1)!.confirmed[0]
    && JSON.stringify(ss.at(-1)!.records[0]) === '[0,10,1]'
    && ['[0,11,1]', '[0,10,2]'].includes(JSON.stringify(ss.at(-1)!.accepted[0]))
    && ss.slice(0, -1).some(s => !s.confirmed[0] && s.records[0].length === 3),
  'stale-admission': ss => ss.at(-1)!.published[0] && ss.at(-1)!.snapshot[0] < ss.at(-1)!.plan[0]
    && ss.at(-1)!.confirmed[0] && ss.at(-1)!.confirmed[1],
  'timeout-release': ss => ss.at(-1)!.dead[0] && ss.at(-1)!.records[1].length === 0
    && ss.some(s => s.records[1].length === 3),
};

for (const name of Object.keys(reservationCases) as (keyof typeof reservationCases)[]) {
  test(`native reservation: ${name}`, { timeout: 100000 }, () => {
    const { summary, trace } = checkReservations(root, join(output, 'reservations'), name);

    if (summary.expectedFailure) {
      assert(causes[name](trace.map(step => step.Node.state)), `CausalNativeWitness:${name}`);

      if (name === 'conflicting-ack') {
        assert(trace.some(step => step.Name.includes('Reconcile')), 'ActualReconciliationPath');
        const final = trace.at(-1)!.Node.state;

        assert.notDeepEqual(final.accepted[0], final.records[0], 'ConfirmedIdentityDiffersFromDurableRecord');
      }
    } else {
      assert(summary.states > 20, 'NontrivialPositiveExploration');
    }
  });
}
