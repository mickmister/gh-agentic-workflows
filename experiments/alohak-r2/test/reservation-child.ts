import { ReservationStore, type ReservationIdentity } from '../src/reservations.js';

// Offline test worker, no inherited credentials, fixed IPC result and no dispatch.
process.once('message', async (message: { endpoint: string; identity: ReservationIdentity; recover?: boolean }) => {
  const store = new ReservationStore(message.endpoint, 'bucket', 'offline/reserve/');

  try {
    let result;

    if (message.recover) {
      const exact = await store.reconcile(message.identity);
      const shared = await store.reserve({ ...message.identity, task: 'shared' });
      const goal = await store.readGoal(message.identity.workspace, message.identity.goal);

      if (exact.kind !== 'confirmed' || shared.kind !== 'confirmed' || !goal) throw Error('Incomplete recovery');

      result = await store.publishGoal(goal);
    } else {
      result = await store.reserve(message.identity);
    }

    process.send?.(result, () => process.disconnect());
  } catch {
    process.exitCode = 1;
    process.send?.({ kind: 'unknown' }, () => process.disconnect());
  } finally { store.close(); }
});
