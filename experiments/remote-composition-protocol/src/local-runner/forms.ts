import { z } from 'zod';

const identifier = z.string().regex(/^[a-z][a-z0-9_]*$/);
const choice = z.object({ id: identifier, label: z.string().min(1), description: z.string().optional() }).strict();
const common = { id: identifier, title: z.string().min(1), description: z.string().optional(), required: z.boolean().optional() };

export const formSchema = z.object({
  format: z.literal('standard'), id: identifier, title: z.string().min(1), description: z.string().optional(),
  questions: z.array(z.discriminatedUnion('type', [
    z.object({ ...common, type: z.literal('choices'), choices: z.array(choice).min(1) }).strict(),
    z.object({ ...common, type: z.literal('textarea'), placeholder: z.string().optional() }).strict(),
  ])).min(1),
}).strict().superRefine((form, ctx) => {
  const keys = new Set<string>();

  const add = (key: string) => {
    if (keys.has(key) || ['__proto__', 'constructor', 'prototype'].includes(key)) ctx.addIssue({ code: 'custom', message: `Duplicate/unsafe field: ${key}` });

    keys.add(key);
  };

  for (const question of form.questions) {
    add(question.id);
    add(`${question.id}_more_info`);

    if (question.type === 'choices') {
      const ids = new Set<string>();

      for (const option of question.choices) {
        if (ids.has(option.id)) ctx.addIssue({ code: 'custom', message: 'Duplicate choice' });

        ids.add(option.id);
        add(`${question.id}_${option.id}_more_info`);
      }
    }
  }
});
export type ReviewForm = z.infer<typeof formSchema>;
export type Answers = Record<string, string | Record<string, boolean>>;

/** Standard BeadsForm JSON: every choice is explicit, notes stay independent of selection. */
export function normalizeAnswers(inputForm: ReviewForm, raw: unknown): Answers {
  const form = formSchema.parse(inputForm);
  const values = z.record(z.string(), z.unknown()).parse(raw);
  const allowed = new Set<string>();
  const result: Answers = {};

  const text = (key: string) => {
    allowed.add(key);
    const value = values[key];

    if (value !== undefined && typeof value !== 'string') throw Error(`Expected text: ${key}`);

    if (typeof value === 'string' && value !== '') result[key] = value;
  };

  for (const question of form.questions) {
    allowed.add(question.id);

    if (question.type === 'choices') {
      const value = values[question.id];
      const ids = new Set(question.choices.map(option => option.id));
      let selected = new Set<string>();

      if (Array.isArray(value)) {
        if (!value.every(id => typeof id === 'string' && ids.has(id))) throw Error(`Unknown choice: ${question.id}`);

        selected = new Set(value);
      } else if (value !== undefined) {
        const object = z.record(z.string(), z.boolean()).parse(value);

        if (Object.keys(object).some(id => !ids.has(id))) throw Error(`Unknown choice: ${question.id}`);

        selected = new Set(Object.keys(object).filter(id => object[id]));
      }

      // Required choices are deliberately not interpreted as "check at least one".
      result[question.id] = Object.fromEntries(question.choices.map(option => [option.id, selected.has(option.id)]));
      for (const option of question.choices) text(`${question.id}_${option.id}_more_info`);
    } else {
      text(question.id);
      const value = values[question.id];

      if (question.required && !(typeof value === 'string' && value.trim())) throw Error(`Required text: ${question.title}`);
    }

    text(`${question.id}_more_info`);
  }

  if (Object.keys(values).some(key => !allowed.has(key))) throw Error('Unknown answer field');

  return result;
}
