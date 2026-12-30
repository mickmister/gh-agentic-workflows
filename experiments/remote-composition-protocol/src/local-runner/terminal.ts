import * as clack from '@clack/prompts';
import { normalizeAnswers, type Answers, type ReviewForm } from './forms.js';
import { type LocalRunner, type PendingReview } from './runner.js';
import { workflowCatalog } from './catalog.js';
import type { WorkflowId } from './workflows.js';

/** Small injectable prompt surface for deterministic cancellation/edit tests. */
export interface FormPrompts {
  choices(message: string, options: { value: string; label: string; hint?: string }[], initial: string[]): Promise<string[] | symbol>;
  text(message: string, initial: string, required?: boolean): Promise<string | symbol>;
  action(): Promise<'submit' | 'edit' | 'cancel' | symbol>;
  preview(value: Answers): void;
}
export const clackFormPrompts: FormPrompts = {
  choices: (message, options, initial) => clack.multiselect({ message, options, initialValues: initial, required: false }),
  text: (message, initial, required) => clack.multiline({ message: `${message} · Enter twice to finish`, initialValue: initial,
    validate: value => required && !value?.trim() ? 'Required' : undefined }),
  action: () => clack.select({ message: 'Review the JSON above. Nothing is saved until explicit submit.', options: [
    { value: 'submit' as const, label: 'Submit these answers and continue workflow' },
    { value: 'edit' as const, label: 'Edit answers' }, { value: 'cancel' as const, label: 'Cancel — leave pending' },
  ], initialValue: 'edit' }),
  preview: value => clack.note(JSON.stringify(value, null, 2), 'Review normalized response (false means unchecked)'),
};

/** Cancellation never delivers a signal. Edits stay in memory until the final explicit submit. */
export async function collectReview(form: ReviewForm, prompts: FormPrompts = clackFormPrompts): Promise<Answers | undefined> {
  const draft: Record<string, unknown> = {};

  while (true) {
    for (const question of form.questions) {
      if (question.description) clack.log.info(question.description);

      if (question.type === 'choices') {
        const previous = draft[question.id];
        const initial = Array.isArray(previous) ? previous as string[] : [];
        const selected = await prompts.choices(question.title, question.choices.map(option => ({ value: option.id, label: option.label, hint: option.description })), initial);

        if (typeof selected === 'symbol') return undefined;

        draft[question.id] = selected;

        // Ask for EVERY option, irrespective of checked state.
        for (const option of question.choices) {
          const key = `${question.id}_${option.id}_more_info`;
          const note = await prompts.text(`Notes for ${option.label} (${selected.includes(option.id) ? 'checked' : 'unchecked'}, optional)`, String(draft[key] ?? ''));

          if (typeof note === 'symbol') return undefined;

          draft[key] = note;
        }
      } else {
        const text = await prompts.text(question.title, String(draft[question.id] ?? ''), question.required);

        if (typeof text === 'symbol') return undefined;

        draft[question.id] = text;
      }

      const key = `${question.id}_more_info`;
      const notes = await prompts.text(`Question notes: ${question.title} (optional)`, String(draft[key] ?? ''));

      if (typeof notes === 'symbol') return undefined;

      draft[key] = notes;
    }

    const answers = normalizeAnswers(form, draft);

    prompts.preview(answers);
    const action = await prompts.action();

    if (typeof action === 'symbol' || action === 'cancel') return undefined;

    if (action === 'submit') return answers;
  }
}

export async function answerReview(runner: LocalRunner, review: PendingReview, prompts: FormPrompts = clackFormPrompts) {
  const answers = await collectReview(review.form, prompts);

  if (!answers) return { kind: 'cancelled' as const };

  return runner.answer(review, answers);
}

export async function terminal(runner: LocalRunner) {
  clack.intro('Alohak — local native workflows');
  const action = await clack.select({ message: 'Action', options: [
    { value: 'run', label: 'Choose and start a workflow' }, { value: 'status', label: 'Status' },
    { value: 'inbox', label: 'Pending review inbox' }, { value: 'recover', label: 'Recover interrupted runs' },
  ] });

  if (clack.isCancel(action)) return;

  if (action === 'status') {
    const runs = await runner.status();

    if (Array.isArray(runs)) clack.note(runs.map(run => `${run.status.padEnd(12)} ${run.workflowId}  ${run.runId}`).join('\n') || 'No runs yet.', 'Runs');
  }

  if (action === 'recover') clack.note(JSON.stringify(await runner.recover(), null, 2), 'Native recovery');

  if (action === 'run') {
    const id = await clack.select({ message: 'Workflow', options: workflowCatalog.map(item => ({ value: item.id as WorkflowId, label: item.title, hint: item.description })) });

    if (clack.isCancel(id)) return;

    const example = id === 'local-budget' ? '{"items":[{"name":"Hosting","cents":1200}],"ceilingCents":2000}' : '{"release":"local-v1"}';
    const input = await clack.text({ message: 'Workflow input JSON', initialValue: example, validate: value => {
      try { JSON.parse(value ?? ''); } catch { return 'Enter valid JSON'; }
    } });

    if (clack.isCancel(input)) return;

    const result = await runner.run(id, JSON.parse(input));

    clack.note(result.kind === 'paused' ? `Run ${result.runId} is waiting. Open the review inbox when ready.` : JSON.stringify(result, null, 2), 'Run result');
  }

  if (action === 'inbox') {
    const inbox = await runner.inbox();

    if (!inbox.length) return clack.outro('No pending reviews.');

    const selected = await clack.select({ message: 'Choose a review', options: inbox.map((review, index) => ({ value: index, label: `${review.form.title} · ${review.runId.slice(0, 8)}`, hint: `${review.workflowId}@${review.workflowVersion}` })) });

    if (clack.isCancel(selected)) return;

    const ticket = inbox[selected];

    if (ticket.form.description) clack.log.info(ticket.form.description);

    const result = await answerReview(runner, ticket);

    if (result.kind === 'cancelled') return clack.outro('No response submitted. The review remains pending.');

    clack.note(`${ticket.runId}: ${result.kind}`, 'Review result');
  }

  clack.outro('Run npm run local again for status or pending reviews.');
}
