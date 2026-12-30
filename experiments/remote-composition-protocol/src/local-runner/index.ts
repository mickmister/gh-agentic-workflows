import { pathToFileURL } from 'node:url';
import { createLocalRunner } from './runner.js';
import { terminal } from './terminal.js';
import { watchProgress } from './progress.js';

export { createLocalRunner, localHome, type LocalRunner, type PendingReview } from './runner.js';
export { normalizeAnswers, formSchema, type Answers, type ReviewForm } from './forms.js';
export { answerReview, collectReview, terminal, type FormPrompts } from './terminal.js';
export { workflowCatalog } from './catalog.js';
export { projectProgress, projectRuns, type RunProgress, type ObservedOperation } from './projection.js';

export async function main(args = process.argv.slice(2)) {
  const runner = createLocalRunner();
  const [command, ...rest] = args;
  let result: unknown;

  if (!command) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('Interactive mode needs a TTY; use run/status/inbox/answer/recover commands instead');

    await terminal(runner);

    return;
  }

  if (command === 'watch') {
    const ids = rest.filter(arg => arg !== '--once');

    if (ids.length > 1 || ids.some(arg => arg.startsWith('--')) || rest.filter(arg => arg === '--once').length > 1) throw Error('Usage: watch [runId] [--once]');

    await watchProgress(runner.home, ids[0], rest.includes('--once'));

    return;
  }

  if (command === 'run') {
    const [id, json] = rest;

    if (id !== 'local-budget' && id !== 'local-release') throw Error('Choose local-budget or local-release');

    result = await runner.run(id, JSON.parse(json ?? '{}'));
  } else if (command === 'status') result = await runner.status(rest[0]);
  else if (command === 'inbox') result = await runner.inbox();
  else if (command === 'recover') result = await runner.recover();
  else if (command === 'answer') {
    // Full inbox ticket is required; never silently refresh a stale UI ticket by run ID.
    if (rest.length !== 2) throw Error('answer requires a review ticket JSON and answer JSON');

    result = await runner.answer(JSON.parse(rest[0]), JSON.parse(rest[1]));
  } else throw Error('Commands: run <workflow> <json> | status [runId] | inbox | answer <ticket-json> <answers-json> | recover | watch [runId] [--once]');

  console.log(JSON.stringify(result ?? null, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
}
