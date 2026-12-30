import type { ProgressSnapshot } from './progress.js';
import { projectRuns, type RunProgress } from './projection.js';

export function safeTerminal(value: string): string {
  return value.replace(/[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, '?');
}

const segments = new Intl.Segmenter('en', { granularity: 'grapheme' });

const width = (text: string) => {
  if (/^[\p{Mark}\u200d\ufe0f]+$/u.test(text)) return 0;

  return /\p{Regional_Indicator}|\u20e3|\p{Extended_Pictographic}|[\u1100-\u115f\u2329\u232a\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]/u.test(text) ? 2 : 1;
};

export function cellWidth(text: string): number {
  return [...segments.segment(safeTerminal(text))].reduce((sum, item) => sum + width(item.segment), 0);
}

export function clipCells(text: string, cells: number): string {
  let result = '';
  let used = 0;

  for (const { segment } of segments.segment(safeTerminal(text))) {
    const size = width(segment);

    if (used + size > Math.max(0, cells)) break;

    result += segment;
    used += size;
  }

  return result;
}

const duration = (ms: number) => ms < 1000 ? `${Math.floor(ms)}ms` : ms < 60000 ? `${Math.floor(ms / 1000)}s` : ms < 3600000 ? `${Math.floor(ms / 60000)}m` : `${Math.floor(ms / 3600000)}h`;

export const ageLabel = (run: RunProgress) => run.ageMs === null ? 'age unknown' : `${duration(run.ageMs)} old`;

export function progressLines(run: RunProgress): string[] {
  const p = run.progress;

  if (run.closed) return [
    p.total === undefined ? `${p.completed ?? '?'} done · unfinished unknown` : `${p.completed}/${p.total} completed · ${p.unfinished} unfinished`,
    `Outcome: ${run.status}`, 'Closed · no further work scheduled',
  ];

  return [p.total === undefined ? `${p.completed ?? '?'} done · ${p.active.length} active · remaining unknown` :
    `${p.completed}/${p.total} completed · ${p.remaining} remaining (incl active)`,
  p.waiting.length ? `Waiting: ${p.waiting.join(', ')}` : `Current: ${p.active.join(', ') || 'none'}`,
  p.waiting.length ? 'Blocked · awaiting resolution' : `Next: ${p.next.join(', ') || (p.total === undefined ? 'unknown' : 'none')}`];
}

export function detailLines(run: RunProgress): string[] {
  const lines = [...progressLines(run), `${run.workflowId}@${run.version ?? '?'}  ·  ${run.status}`, run.runId,
    `Updated: ${run.updatedAt} (${ageLabel(run)})`,
    observationLabel(run), '', 'Observed native operations'];

  if (!run.observed.length) lines.push('  No operation evidence.');

  for (const item of run.observed) {
    lines.push(`  ${item.state[0].toUpperCase()}${item.state.slice(1)}: ${item.id}`);

    if (item.source) lines.push(`    ${item.source.kind} at ${item.source.file}:${item.source.line}:${item.source.column}${item.source.scope.length ? ` [${item.source.scope.join('; ')}]` : ''}`);
    else lines.push('    Source location unknown / ambiguous.');

    if (item.elapsedMs !== undefined || item.attempts !== undefined) lines.push(`    ${item.elapsedMs === undefined ? '' : `Observed elapsed: ${duration(item.elapsedMs)} (through last evidence/snapshot)`}${item.attempts === undefined ? '' : `  attempts: ${item.attempts}`}`);

    if (item.humanGate) {
      lines.push(`    Human review gate${run.workflowId === 'local-release' ? ' · release' : ''} · ${item.questionCount ?? '?'} questions`);

      if (item.questionCount !== undefined) lines.push('    Exit watch; npm run local → Pending review inbox.');
      else lines.push('    Native approval pending; use its owning approval interface.');
    }
  }

  if (!run.closed && run.progress.total === undefined) {
    lines.push('', 'Possible source operations (not a remaining count)');

    for (const site of run.possible) lines.push(`  Possible: ${site.kind} ${site.id ?? '<dynamic/implicit>'}`,
      `    at ${site.file}:${site.line}:${site.column}`, `    scope: ${site.scope.join('; ') || 'handler'} · not guaranteed`);
  }

  lines.push('', 'Unknowns / limits', ...run.unknowns.map(text => `  ${text}`));

  return lines.map(safeTerminal);
}

export function renderProgress(snapshots: ProgressSnapshot[], now = Date.now()): string {
  const runs = projectRuns(snapshots, now);
  const open = runs.filter(run => !run.closed).length;

  return [`Alohak / Local workflows  ${open} open · ${runs.length - open} closed`,
    'Last observed state. Snapshots can be stale after an interruption.',
    ...(!runs.length ? ['No readable snapshots. Older runs may have none.'] : runs.flatMap(run => ['', ...detailLines(run)]))].map(safeTerminal).join('\n');
}

export interface WatchState { selected?: string; pane: 'list' | 'detail'; scroll: number }

export function reconcile(state: WatchState, runs: RunProgress[]): WatchState {
  const selected = runs.some(run => run.runId === state.selected) ? state.selected : runs[0]?.runId;

  return { ...state, selected, scroll: selected === state.selected ? state.scroll : 0 };
}

export function navigate(state: WatchState, key: string, runs: RunProgress[]): WatchState {
  if (key === 'left' || key === 'backspace' || key === 'escape' || key === 'h') return { ...state, pane: 'list', scroll: 0 };

  if (key === 'return' || key === 'right' || key === 'l' || key === 'tab') return { ...state, pane: 'detail' };

  const delta = key === 'down' || key === 'j' ? 1 : key === 'up' || key === 'k' ? -1 : 0;

  if (state.pane === 'detail') return { ...state, scroll: Math.max(0, state.scroll + delta) };

  const index = Math.max(0, runs.findIndex(run => run.runId === state.selected));

  return { ...state, selected: runs[Math.max(0, Math.min(runs.length - 1, index + delta))]?.runId, scroll: 0 };
}

export function observationLabel(run: RunProgress): string {
  if (run.closed) return 'Terminal outcome · last captured evidence';

  if (run.status === 'paused' || run.observed.some(item => item.state === 'waiting')) return 'Waiting · silence is normal; last captured evidence';

  return run.stale ? 'STALE ACTIVE · no recent evidence; liveness unknown' : 'Active · last captured evidence, not live state';
}

interface TreeRow { text: string; tone?: string }
const tones: Record<string, string> = { done: '32', current: '36', waiting: '33', failed: '31', muted: '90' };

/** TTY-only compact tree; the plain --once report remains independent. */
export function stepTree(run: RunProgress): TreeRow[] {
  const counts = ['done', 'current', 'waiting', 'failed'].map(state => `${run.observed.filter(item => item.state === state).length} ${state}`).join(' · ');
  const rows: TreeRow[] = [
    { text: `${run.workflowId}@${run.version ?? '?'} · ${run.status}` },
    { text: run.runId, tone: 'muted' },
    { text: `Updated ${run.updatedAt} · ${ageLabel(run)}`, tone: 'muted' },
    { text: observationLabel(run), tone: run.stale ? 'waiting' : 'muted' },
    { text: '' }, { text: `Observed · ${counts}` },
  ];

  if (!run.observed.length) rows.push({ text: '└─ No operation evidence', tone: 'muted' });

  run.observed.forEach((item, index) => {
    const last = index === run.observed.length - 1;
    const stem = last ? '   ' : '│  ';
    const timing = [item.elapsedMs === undefined ? '' : `${duration(item.elapsedMs)} elapsed`, item.attempts === undefined ? '' : `${item.attempts} attempts`].filter(Boolean).join(' · ');

    rows.push({ text: `${last ? '└─' : '├─'} ${item.state} · ${item.id}${timing ? ` · ${timing}` : ''}`, tone: item.state });
    rows.push({ text: `${stem}└─ ${item.source ? `${item.source.kind} · ${item.source.file}:${item.source.line}:${item.source.column}${item.source.scope.length ? ` [${item.source.scope.join('; ')}]` : ''}` : 'source unknown / ambiguous'}`, tone: 'muted' });

    if (item.humanGate) {
      rows.push({ text: `${stem}   Human ${run.workflowId === 'local-release' ? 'release ' : ''}gate · ${item.questionCount ?? '?'} questions`, tone: 'waiting' });
      rows.push({ text: `${stem}   ${item.questionCount !== undefined ? 'Exit → npm run local → Pending review inbox' : 'Use the owning native approval interface'}`, tone: 'muted' });
    }
  });

  if (run.observed.some(item => item.elapsedMs !== undefined)) rows.push({ text: 'Elapsed ends at captured evidence, not now.', tone: 'muted' });

  if (!run.closed && run.progress.total === undefined) {
    rows.push({ text: '' }, { text: 'Possible source · not a remaining count' });
    run.possible.forEach((site, index) => {
      const last = index === run.possible.length - 1;

      rows.push({ text: `${last ? '└─' : '├─'} ${site.kind} · ${site.id ?? '<dynamic/implicit>'}` });
      rows.push({ text: `${last ? '   ' : '│  '}└─ ${site.file}:${site.line}:${site.column} [${site.scope.join('; ') || 'handler'}] · possible only`, tone: 'muted' });
    });
  }

  rows.push({ text: '' }, { text: 'Unknowns / limits' });
  run.unknowns.forEach((text, index) => rows.push({ text: `${index === run.unknowns.length - 1 ? '└─' : '├─'} ${text}`, tone: 'muted' }));

  return rows;
}

/** Wrap before adding ANSI. Continuations retain indentation; no grapheme is split. */
export function wrapCells(text: string, cells: number): string[] {
  const available = Math.max(1, cells);
  const clean = safeTerminal(text);
  const indent = Math.min(clean.match(/^\s*/)?.[0].length ?? 0, Math.max(0, available - 2));
  const continuation = ' '.repeat(indent);
  const lines: string[] = [];
  let line = '';
  let used = 0;

  for (const { segment } of segments.segment(clean)) {
    const size = width(segment);

    if (used + size > available && line.length) {
      lines.push(line);
      line = continuation;
      used = indent;
    }

    // A two-cell grapheme cannot fit a one-cell viewport. Use a visible placeholder.
    const value = size > available - used ? '?' : segment;

    line += value;
    used += value === '?' ? 1 : size;
  }

  lines.push(line);

  return lines;
}

export function screenLayout(columns: number, rows: number) {
  const cols = Math.max(1, columns - 1);
  const wide = cols >= 90;
  const listWidth = wide ? Math.min(42, Math.floor(cols * 0.36)) : cols;

  return { cols, wide, listWidth, detailWidth: wide ? cols - listWidth - 3 : cols, bodyHeight: Math.max(0, rows - 7) };
}

export function wrappedTree(run: RunProgress | undefined, cells: number): TreeRow[] {
  return (run ? stepTree(run) : [{ text: 'No readable snapshots. Older runs may have none.' }])
    .flatMap(row => wrapCells(row.text, cells).map(text => ({ ...row, text })));
}

export function scrollLimit(run: RunProgress | undefined, columns: number, rows: number): number {
  const layout = screenLayout(columns, rows);

  return Math.max(0, wrappedTree(run, layout.detailWidth).length - layout.bodyHeight);
}

export function renderScreen(runs: RunProgress[], state: WatchState, columns: number, rows: number, color = false): string {
  const { cols, wide, listWidth, detailWidth, bodyHeight } = screenLayout(columns, rows);
  const selected = runs.find(run => run.runId === state.selected);
  const details = wrappedTree(selected, detailWidth);
  const scroll = Math.min(state.scroll, Math.max(0, details.length - bodyHeight));
  const index = Math.max(0, runs.findIndex(run => run.runId === state.selected));
  const start = Math.max(0, index - bodyHeight + 1);
  const visible = runs.slice(start, start + bodyHeight);

  const paint = (text: string, code?: string) => color && code ? `\x1b[${code}m${text}\x1b[0m` : text;

  const pad = (text: string, cells: number) => {
    const clipped = clipCells(text, cells);

    return clipped + ' '.repeat(Math.max(0, cells - cellWidth(clipped)));
  };

  const listRow = (i: number) => {
    const run = visible[i];

    if (!run) return pad(i === 0 ? 'No readable snapshots.' : '', listWidth);

    const active = run.runId === state.selected;
    const text = pad(`${active ? '›' : ' '} ${clipCells(run.runId, 8)}  ${run.status} · ${run.workflowId}`, listWidth);
    const tone = run.status === 'errored' || run.status === 'aborted' ? '31' : run.closed ? '32' : run.status === 'paused' ? '33' : '36';

    return paint(text, active ? state.pane === 'list' ? '7' : '1' : tone);
  };

  const body = Array.from({ length: bodyHeight }, (_, i) => {
    const detail = details[scroll + i];
    const right = paint(pad(detail?.text ?? '', detailWidth), tones[detail?.tone ?? '']);

    if (!wide) return state.pane === 'list' ? listRow(i) : right;

    return `${listRow(i)} │ ${right}`;
  });
  const open = runs.filter(run => !run.closed).length;
  const listTitle = `${state.pane === 'list' ? '●' : '○'} RUNS · ${runs.length}`;
  const detailTitle = `${state.pane === 'detail' ? '●' : '○'} DETAILS · ${selected ? ageLabel(selected) : 'no selection'}`;
  const titles = wide ? `${pad(listTitle, listWidth)} │ ${pad(detailTitle, detailWidth)}` : pad(state.pane === 'list' ? listTitle : detailTitle, cols);
  const footer = cols < 55 ? 'q:exit  j/k:move  Enter:view  ←:back' : 'q/Ctrl-C:exit  ↑↓ j/k:move/scroll  Enter/→:detail  ←/Esc:back';
  const lines = [paint(clipCells(`Alohak / Local workflows · ${open} open · ${runs.length - open} closed`, cols), '36'),
    paint(titles, '36'),
    ...(selected ? progressLines(selected) : ['No selection', '', '']).map(line => paint(clipCells(line, cols), '1')),
    ...body,
    paint(clipCells(`Read-only · private snapshots · 1s refresh${state.pane === 'detail' ? ` · rows ${scroll + 1}–${Math.min(details.length, scroll + bodyHeight)}/${details.length}` : ''}`, cols), '90'),
    paint(clipCells(footer, cols), '36')];

  return lines.slice(-Math.max(1, rows)).join('\r\n');
}

/** Overwrite changed rows and clear their tails, never clear the whole screen on refresh. */
export function screenPatch(previous: string, next: string): string {
  const before = previous ? previous.split('\r\n') : [];
  const after = next.split('\r\n');
  let patch = '';

  for (let i = 0; i < Math.max(before.length, after.length); i++) {
    if (before[i] !== after[i]) patch += `\x1b[${i + 1};1H${after[i] ?? ''}\x1b[K`;
  }

  return patch;
}
