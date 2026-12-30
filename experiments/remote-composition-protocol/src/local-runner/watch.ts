import { emitKeypressEvents } from 'node:readline';
import { readProgress } from './progress.js';
import { projectRuns, type RunProgress } from './projection.js';
import { navigate, reconcile, renderProgress, renderScreen, screenPatch, scrollLimit, type WatchState } from './progress-view.js';

/** Only the snapshot reader is used here: never a database, lock, inbox or workflow. */
export async function watchProgress(home: string, runId?: string, once = false) {
  const input = process.stdin;
  const output = process.stdout;
  const live = !!input.isTTY && !!output.isTTY && !once;
  const wasRaw = input.isRaw;
  const wasFlowing = input.readableFlowing;
  let stopped = false;
  let failure: unknown;
  let wake: (() => void) | undefined;
  let runs: RunProgress[] = [];
  let previous = '';
  let state: WatchState = { selected: runId, pane: runId ? 'detail' : 'list', scroll: 0 };

  const stop = () => { stopped = true; wake?.(); };

  const draw = () => {
    if (!live || stopped) return;

    const selected = runs.find(run => run.runId === state.selected);
    const limit = scrollLimit(selected, output.columns || 80, output.rows || 24);

    state = { ...state, scroll: Math.min(state.scroll, limit) };
    const screen = renderScreen(runs, state, output.columns || 80, output.rows || 24, process.env.NO_COLOR === undefined);

    output.write(screenPatch(previous, screen));
    previous = screen;
  };

  const safely = (action: () => void) => {
    try { action(); } catch (error) { failure = error; stop(); }
  };

  const keypress = (text: string, key: { name?: string; ctrl?: boolean } = {}) => safely(() => {
    if (text === 'q' || key.ctrl && key.name === 'c') {
      stop();

      return;
    }

    state = navigate(state, key.name ?? text, runs);
    draw();
  });
  const resize = () => safely(() => { previous = ''; draw(); });

  const onError = (error: Error) => { failure = error; stop(); };

  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const;

  try {
    for (const signal of signals) process.once(signal, stop);

    output.on('error', onError);

    if (live) {
      emitKeypressEvents(input);
      input.on('keypress', keypress);
      input.on('error', onError);
      output.on('resize', resize);
      input.setRawMode(true);
      input.resume();
      output.write('\x1b[?1049h\x1b[?25l');
    }

    do {
      // Reads are awaited serially. Input and resize redraw cached data, never start reads.
      const snapshots = await readProgress(home, runId);

      if (stopped) break;

      runs = projectRuns(snapshots, Date.now());
      state = reconcile(state, runs);

      if (live) draw();
      else output.write(`${renderProgress(snapshots)}\n`);

      if (once || stopped) break;

      await new Promise<void>(resolve => {
        const timer = setTimeout(() => { wake = undefined; resolve(); }, 1000);

        wake = () => { clearTimeout(timer); wake = undefined; resolve(); };
      });
    } while (!stopped);

    if (failure) throw failure;
  } finally {
    stop();

    for (const signal of signals) process.removeListener(signal, stop);

    output.removeListener('resize', resize);
    input.removeListener('keypress', keypress);
    input.removeListener('error', onError);

    try {
      if (live) {
        try { input.setRawMode(!!wasRaw); } finally {
          if (wasFlowing !== true) input.pause();

          output.write('\x1b[0m\x1b[?25h\x1b[?1049l');
        }
      }
    } finally { output.removeListener('error', onError); }
  }
}
