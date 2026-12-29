import { createWorkflow } from '@tanstack/workflow-core';
import { z } from 'zod';
import { formSchema, normalizeAnswers, type Answers } from './forms.js';

export const reviewForm = formSchema.parse({
  format: 'standard', id: 'release_review', title: 'Local release checklist',
  description: 'Select only completed checks. Comments are allowed on checked AND unchecked options. No deployment occurs.',
  questions: [
    { type: 'choices', id: 'checks', title: 'Which release checks are complete?', choices: [
      { id: 'tests', label: 'Tests passed' }, { id: 'docs', label: 'Documentation reviewed' },
      { id: 'rollback', label: 'Rollback plan verified' },
    ] },
    { type: 'textarea', id: 'summary', title: 'Release summary', required: true },
  ],
});
export const releaseInput = z.object({ release: z.string().trim().min(1).max(200) }).strict();
export const budgetInput = z.object({ items: z.array(z.object({ name: z.string().min(1), cents: z.number().int().nonnegative().max(1_000_000_000) }).strict()).min(1).max(100), ceilingCents: z.number().int().nonnegative() }).strict();

const budget = createWorkflow({ id: 'local-budget', version: 'v1' }).handler(async ctx => {
  const input = budgetInput.parse(ctx.input);
  const totalCents = await ctx.step('sum-costs', () => input.items.reduce((sum, item) => sum + item.cents, 0));

  return { totalCents, ceilingCents: input.ceilingCents, withinBudget: totalCents <= input.ceilingCents, remainingCents: input.ceilingCents - totalCents };
});
const release = createWorkflow({ id: 'local-release', version: 'v1' }).handler(async ctx => {
  const input = releaseInput.parse(ctx.input);

  const { form } = await ctx.step('prepare-review', () => ({ release: input.release, form: { ...reviewForm, title: `Release ${input.release} checklist` } }));
  const raw = await ctx.waitForEvent<Answers>('release-reviewed', { id: 'release-review-v1', meta: { form } });
  const answers = normalizeAnswers(reviewForm, raw);
  const checks = answers.checks as Record<string, boolean>;

  return { release: input.release, ready: Object.values(checks).every(Boolean), answers };
});

export const workflowCatalog = Object.freeze([
  { id: 'local-budget', title: 'Budget calculator', description: 'Sum line items and compare against a spending ceiling; no external effects.' },
  { id: 'local-release', title: 'Release checklist review', description: 'Persist a human checklist wait, then calculate readiness; never deploys.' },
]);
export const workflows = {
  'local-budget': { version: 'v1', load: async () => budget },
  'local-release': { version: 'v1', load: async () => release },
};
export type WorkflowId = keyof typeof workflows;

export function parseInput(id: WorkflowId, input: unknown) {
  if (id === 'local-budget') return budgetInput.parse(input);

  if (id === 'local-release') return releaseInput.parse(input);

  throw Error('Unknown local workflow');
}
