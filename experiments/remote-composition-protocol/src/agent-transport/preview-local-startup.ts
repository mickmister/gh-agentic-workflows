import { readyCanaryServer } from './preview-canary-startup.js';
import { previewTermination } from './preview-local-lifecycle.js';

/** Lifecycle seam only: cannot acquire resources, admit execution or spawn.
 * Production supplies the real announcement, strict health and process observer. */
export function previewLocalStartup(input: Parameters<typeof readyCanaryServer>[0]) {
  let ready = false;
  let terminal = false;
  const cancellation = new AbortController();
  const signal = AbortSignal.any([input.signal, cancellation.signal]);

  const revoke = () => { terminal = true; ready = false; cancellation.abort(); };

  const stop = previewTermination(async () => {
    input.evidence('cleanup', 'begin');

    try { await input.state.stop(); input.evidence('cleanup', 'ok'); }
    catch { input.evidence('cleanup', 'failed');

 throw Error('Preview termination failed'); }
  }, signal, revoke);
  const available = () => ready && !terminal && !signal.aborted && input.state.healthy();

  return {
    revoke,
    stop,
    available,
    connect(port: number, operation: AbortSignal | undefined, callback?: () => void) {
      operation?.throwIfAborted();

      if (port !== 4096 || !available()) throw Error('Preview port refused');

      callback?.();
      operation?.throwIfAborted();

      if (!available()) throw Error('Preview port refused');

      return { url: 'http://127.0.0.1:4096' };
    },
    async start() {
      try {
        await readyCanaryServer({ ...input, signal, state: { healthy: input.state.healthy, stop } });
        signal.throwIfAborted();

        if (terminal || !input.state.healthy()) throw Error('Preview startup unavailable');

        ready = true;
      } catch (error) { revoke(); await stop();

 throw error; }
    },
  };
}
