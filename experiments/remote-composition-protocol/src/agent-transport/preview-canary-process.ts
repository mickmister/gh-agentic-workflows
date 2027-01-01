import type { ChildProcess } from 'node:child_process';
import { setTimeout, clearTimeout } from 'node:timers';

type ProcessEvents = Pick<ChildProcess, 'on' | 'kill'>;
type Exit = { code: number | null; signal: NodeJS.Signals | null };

/** Observe immediately after spawn. Error is never evidence of exit. */
export function observeCanaryProcess(child: ProcessEvents, graceMs = 5000) {
  let exit: Exit | undefined;
  let errored = false;
  let stopping = false;
  let resolveExit: (value: Exit) => void;
  const exited = new Promise<Exit>(resolve => { resolveExit = resolve; });

  child.on('error', () => { errored = true; });
  child.on('exit', (code, signal) => { exit = { code, signal }; resolveExit(exit); });

  const wait = async () => {
    let timer: number | NodeJS.Timeout | undefined;

    try {
      return await Promise.race([exited, new Promise<undefined>(resolve => { timer = setTimeout(resolve, graceMs); })]);
    } finally { clearTimeout(timer); }
  };

  const send = (signal: NodeJS.Signals) => {
    try { return child.kill(signal); } catch { errored = true;

 return false; }
  };

  return {
    healthy: () => !errored && !exit,
    async stop() {
      if (stopping) throw Error('Repeated process cleanup');

      stopping = true;
      const unexpected = !!exit || errored;
      const signalled = !exit && send('SIGTERM');
      const observed = exit ?? await wait();

      if (!observed) {
        send('SIGKILL');
        await wait();

        throw Error('Uncertain graceful cleanup: no timely confirmed exit');
      }

      if (unexpected || errored || !signalled || !(observed.code === 0 && observed.signal === null
        || observed.code === null && observed.signal === 'SIGTERM')) throw Error('Process cleanup failed');
    },
  };
}
