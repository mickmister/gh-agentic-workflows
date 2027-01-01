import type { observeCanaryProcess } from './preview-canary-process.js';

export type CanaryStage = 'admission' | 'workspace' | 'version' | 'port' | 'spawn' | 'announcement' | 'readiness' | 'cleanup' | 'protocol' | 'report';
export type CanaryStatus = 'begin' | 'ok' | 'failed' | 'connection' | 'http' | 'invalid-health' | 'cancelled' | 'process';
export type CanaryEvidence = (stage: CanaryStage, status: CanaryStatus) => void;

/** Keep redirects observable as HTTP failures, without following Location. */
export function probeCanaryHealth(baseUrl: string, signal: AbortSignal) {
  return fetch(new URL('/global/health', baseUrl), { signal, redirect: 'manual' });
}

/** Payload-free health probe. Only connection failures are polled until the
 * parent deadline. An HTTP or schema failure is conclusive, not hidden/retried. */
export async function readyCanaryServer(input: {
  state: ReturnType<typeof observeCanaryProcess>; signal: AbortSignal;
  probe(): Promise<Response>; evidence: CanaryEvidence; pause?: () => Promise<void>;
  announcement?: () => Promise<void>;
}) {
  const { state, signal, evidence } = input;

  const stop = async () => {
    evidence('cleanup', 'begin');

    try { await state.stop(); evidence('cleanup', 'ok'); }
    catch { evidence('cleanup', 'failed');

 throw Error('Canary cleanup failed'); }
  };

  evidence('readiness', 'begin');

  try {
    if (input.announcement) {
      evidence('announcement', 'begin');

      try { await input.announcement(); }
      catch {
        evidence('announcement', signal.aborted ? 'cancelled' : 'failed');

        throw Error('Canary announcement failed');
      }

      evidence('announcement', 'ok');
    }

    while (true) {
      if (signal.aborted) { evidence('readiness', 'cancelled');

 throw Error('Canary cancelled'); }

      if (!state.healthy()) { evidence('readiness', 'process');

 throw Error('Canary process failed'); }

      let response: Response;

      try { response = await input.probe(); }
      catch {
        if (signal.aborted) { evidence('readiness', 'cancelled');

 throw Error('Canary cancelled'); }

        evidence('readiness', 'connection');
        await (input.pause?.() ?? new Promise(resolve => setTimeout(resolve, 50)));
        continue;
      }

      if (response.status !== 200) { evidence('readiness', 'http');

 throw Error('Canary health HTTP failure'); }

      let valid = false;

      try {
        const body = await response.json();

        valid = body?.healthy === true && body?.version === '1.19.6';
      } catch { /* Never expose response or parser exception. */ }

      if (!valid) { evidence('readiness', 'invalid-health');

 throw Error('Canary health invalid'); }

      if (signal.aborted) { evidence('readiness', 'cancelled');

 throw Error('Canary cancelled'); }

      if (!state.healthy()) { evidence('readiness', 'process');

 throw Error('Canary process failed'); }

      evidence('readiness', 'ok');

      return stop;
    }
  } catch {
    await stop();

    throw Error('Canary startup failed');
  }
}
