import type { ChildProcess } from 'node:child_process';

const expected = Buffer.from('opencode server listening on http://127.0.0.1:4096');
const prefix = Buffer.from('opencode server listening');

/** Attach immediately after spawn. Drain both pipes for their lifetime; retain
 * only byte-match counters, never native lines. No independent startup timer. */
export function observeCanaryAnnouncement(child: ChildProcess, signal: AbortSignal) {
  let settled = false;
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const ready = new Promise<void>((yes, no) => { resolve = yes; reject = no; });

  // Observation starts before the coordinator awaits it.
  void ready.catch(() => {});

  const finish = (ok: boolean) => {
    if (settled) return;

    settled = true;
    signal.removeEventListener('abort', abort);

    if (ok) resolve();
    else reject(Error('Canary announcement failed'));
  };

  const abort = () => finish(false);

  child.once('error', abort);
  child.once('exit', abort);
  signal.addEventListener('abort', abort, { once: true });

  if (!child.stdout || !child.stderr || signal.aborted) finish(false);

  // Only stdout can announce readiness. stderr is always discarded.
  child.stderr?.on('data', () => {});
  child.stderr?.on('error', abort);
  child.stdout?.on('error', abort);
  child.stdout?.on('end', abort);
  let position = 0;
  let exact = true;
  let startsMarker = true;

  child.stdout?.on('data', (chunk: Buffer) => {
    if (settled) return; // data listener still drains after readiness/failure

    for (const byte of chunk) {
      if (byte === 10) {
        if (startsMarker && position >= prefix.length) {
          finish(exact && (position === expected.length || position === expected.length + 1));

          return;
        }

        position = 0; exact = true; startsMarker = true;
        continue;
      }

      if (position < prefix.length && byte !== prefix[position]) startsMarker = false;

      if (byte !== expected[position] && !(position === expected.length && byte === 13)) exact = false;

      // Saturate the counter: arbitrary long output uses constant memory.
      position = Math.min(position + 1, expected.length + 2);
    }
  });

  return () => ready;
}
