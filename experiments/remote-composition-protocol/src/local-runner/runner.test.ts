import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { createLocalRunner, localHome } from './runner.js';
import { formSchema, normalizeAnswers } from './forms.js';
import { reviewForm } from './workflows.js';
import { answerReview, collectReview, type FormPrompts } from './terminal.js';

const execute = promisify(execFile);

async function home() { return mkdtemp(join(tmpdir(), 'alohak-local-test-')); }

const answer = { checks: [], checks_docs_more_info: 'Not reviewed yet', checks_more_info: 'Need another day', summary: 'Local release only' };

function prompts(action: 'submit' | 'edit' | 'cancel' | symbol, textResult: string | symbol = ''): FormPrompts {
  return { choices: async () => [], text: async (_message, _initial, required) => required ? 'Release summary' : textResult,
    action: async () => action, preview: () => {} };
}

test('BeadsForm standard normalization retains false, unchecked comments, question notes and textarea', () => {
  const result = normalizeAnswers(reviewForm, answer);

  assert.deepEqual(result, { checks: { tests: false, docs: false, rollback: false }, checks_docs_more_info: 'Not reviewed yet', checks_more_info: 'Need another day', summary: 'Local release only' });
  assert.deepEqual(normalizeAnswers(reviewForm, result), result);
  assert.deepEqual(normalizeAnswers(reviewForm, { checks: { tests: true, docs: false }, summary: 'done', summary_more_info: 'More context', checks_tests_more_info: '' }), {
    checks: { tests: true, docs: false, rollback: false }, summary: 'done', summary_more_info: 'More context',
  });
  assert.throws(() => normalizeAnswers(reviewForm, { ...answer, checks: ['unknown'] }), /Unknown choice/);
  assert.throws(() => normalizeAnswers(reviewForm, { ...answer, checks: { docs: 'false' } }));
  assert.throws(() => normalizeAnswers(reviewForm, { ...answer, summary: ' ' }), /Required text/);
  assert.throws(() => normalizeAnswers(reviewForm, { ...answer, unexpected: false }), /Unknown answer/);
  assert.throws(() => formSchema.parse({ ...reviewForm, questions: [reviewForm.questions[0], reviewForm.questions[0]] }), /Duplicate/);
});

test('terminal starts unchecked, asks comments for ANY option, supports edit, preview, explicit submit and cancellation', async () => {
  const seen: string[] = [];
  const initialSelections: string[][] = [];
  let round = 0;
  const previews: unknown[] = [];
  const fake: FormPrompts = {
    choices: async (_message, _options, initial) => { initialSelections.push(initial);

 return round === 0 ? ['tests'] : []; },
    text: async message => {
      seen.push(message);

      if (message.includes('Documentation reviewed')) return 'Unchecked but discussed';

      if (message === 'Release summary') return 'Summary';

      return '';
    },
    preview: value => previews.push(value),
    action: async () => ++round === 1 ? 'edit' : 'submit',
  };
  const result = await collectReview(reviewForm, fake);

  assert.deepEqual(initialSelections, [[], ['tests']]);
  assert.ok(seen.some(message => message.includes('Documentation reviewed (unchecked')));
  assert.equal(previews.length, 2);
  assert.deepEqual(result?.checks, { tests: false, docs: false, rollback: false });
  assert.equal(result?.checks_docs_more_info, 'Unchecked but discussed');
  assert.equal(await collectReview(reviewForm, prompts('cancel')), undefined);
  assert.equal(await collectReview(reviewForm, prompts(Symbol('cancel'))), undefined);
  assert.equal(await collectReview(reviewForm, prompts('submit', Symbol('cancel'))), undefined);
  assert.equal(await collectReview(reviewForm, { ...prompts('submit'), choices: async () => Symbol('cancel') }), undefined);
});

test('native PGlite run pauses, survives reopen, cancellation stays pending, exact wait resumes with unchecked note', async () => {
  const location = await home();
  const first = createLocalRunner({ home: location });
  const started = await first.run('local-release', { release: 'v-test' }, 'release-test');

  assert.equal(started.kind, 'paused');
  const second = createLocalRunner({ home: location });
  const [review] = await second.inbox();

  assert.equal(review.runId, 'release-test');
  assert.equal(review.name, 'release-reviewed');
  assert.equal(review.stepId, 'release-review-v1');
  assert.deepEqual(review.form, { ...reviewForm, title: 'Release v-test checklist' });
  assert.deepEqual(await answerReview(second, review, prompts('cancel')), { kind: 'cancelled' });
  assert.deepEqual(await second.inbox(), [review]);
  await assert.rejects(second.answer({ ...review, revision: review.revision - 1 }, answer), /Stale/);
  await assert.rejects(second.answer({ ...review, stepId: 'other-wait' }, answer), /Stale/);
  await assert.rejects(second.answer({ ...review, workflowVersion: 'v2' }, answer), /Stale/);
  await assert.rejects(second.answer(review, { ...answer, summary: '' }), /Required/);
  assert.deepEqual(await second.inbox(), [review]);
  const result = await second.answer(review, answer);

  assert.equal(result.kind, 'completed');
  assert.deepEqual(result.run?.output, { release: 'v-test', ready: false, answers: normalizeAnswers(reviewForm, answer) });
  assert.deepEqual(await second.inbox(), []);
  await assert.rejects(second.answer(review, answer), /Stale|already answered/);
  assert.equal((await createLocalRunner({ home: location }).status('release-test') as { status: string }).status, 'finished');
  await assert.rejects(second.run('local-release', { release: 'other' }, 'release-test'), /already exists/);
});

test('two independent waits queue and immediate budget workflow computes a meaningful result', async () => {
  const runner = createLocalRunner({ home: await home() });
  const result = await runner.run('local-budget', { items: [{ name: 'a', cents: 125 }, { name: 'b', cents: 200 }], ceilingCents: 300 });

  assert.equal(result.kind, 'completed');
  assert.deepEqual(result.run?.output, { totalCents: 325, ceilingCents: 300, withinBudget: false, remainingCents: -25 });
  await runner.run('local-release', { release: 'one' }, 'one');
  await runner.run('local-release', { release: 'two' }, 'two');
  const reviews = await runner.inbox();

  assert.equal(reviews.length, 2);
  await runner.answer(reviews.find(review => review.runId === 'two')!, answer);
  assert.deepEqual((await runner.inbox()).map(review => review.runId), ['one']);
});

test('separate OS processes persist and answer exact native review ticket without server', async () => {
  const location = await home();
  const script = join(process.cwd(), 'src/local-runner/index.ts');

  const cli = async (...args: string[]) => {
    const result = await execute(process.execPath, ['--import', 'tsx', script, ...args], { env: { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8', ALOHAK_HOME: location }, timeout: 30000 });

    return JSON.parse(result.stdout);
  };

  const started = await cli('run', 'local-release', '{"release":"cross-process"}');

  assert.equal(started.kind, 'paused');
  const [review] = await cli('inbox');
  const finished = await cli('answer', JSON.stringify(review), JSON.stringify(answer));

  assert.equal(finished.kind, 'completed');
  assert.equal(finished.run.output.answers.checks.docs, false);
  assert.equal(finished.run.output.answers.checks_docs_more_info, 'Not reviewed yet');
  assert.equal((await cli('status', started.runId)).status, 'finished');
  await assert.rejects(cli('answer', JSON.stringify(review), JSON.stringify(answer)), /Stale|already answered/);
});

test('private location rejects relative paths, permissive directories and concurrent/interrupted ownership', async () => {
  assert.throws(() => localHome('relative'), /absolute/);
  const location = await home();
  const runner = createLocalRunner({ home: location });

  await chmod(location, 0o755);
  await assert.rejects(runner.inbox(), /0700/);
  await chmod(location, 0o700);
  await writeFile(join(location, 'owner.lock'), '{"pid":12345}', { mode: 0o600 });
  await assert.rejects(runner.inbox(), /busy or interrupted/);
  assert.equal(await readFile(join(location, 'owner.lock'), 'utf8'), '{"pid":12345}');
  const nested = join(await home(), 'data');

  await mkdir(nested, { mode: 0o700 });
  assert.deepEqual(await createLocalRunner({ home: nested }).inbox(), []);
});
