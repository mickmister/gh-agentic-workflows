import { readFile } from 'node:fs/promises';
import { defineFactory } from './define.js';
import { defineWorkflowRuntime } from '@tanstack/workflow-runtime';
import { z } from 'zod';
import { agentPhase, childScript, phaseOutput, type Audit, type AgentHost, type AgentScript } from './api.js';
import { store, type Ref } from './protocol.js';

const resource = async (name: string) => ({ path: `tests/factory/resources/${name}.md`, text: await readFile(new URL(`../../tests/factory/resources/${name}.md`, import.meta.url), 'utf8') });
const [implementPrompt, reviewPrompt, checkSkill] = await Promise.all([resource('implement'), resource('review'), resource('check')]);

const audit: Audit = async record => {
  const response = await fetch(`${process.env.FACTORY_SINK}/audit`, { method: 'POST', body: JSON.stringify(record), signal: AbortSignal.timeout(5000) });

  if (!response.ok) throw Error('Audit unavailable');
};

// User-authored factories compose phases; host has no implementer/reviewer switch.
export const implementInput = z.strictObject({ humanAnswer: z.string().nullable() });
export const reviewInput = z.strictObject({ humanAnswer: z.string().nullable(), implementation: phaseOutput });
export const implement = agentPhase({ key: 'implement', prompt: implementPrompt, skills: [checkSkill], input: implementInput, output: phaseOutput, maxAttempts: 2 });
export const review = agentPhase({ key: 'review', prompt: reviewPrompt, skills: [checkSkill], input: reviewInput, output: phaseOutput, maxAttempts: 2 });
const input = z.strictObject({ script: childScript });

export const feature: Ref<z.infer<typeof input>, z.infer<typeof phaseOutput>> = { id: 'factory-feature', version: 'v1', input, output: phaseOutput };

export function createFactoryRuntime(hostFor: (script: AgentScript, audit: Audit) => AgentHost) {
  const featureWorkflow = defineFactory({ id: feature.id, version: feature.version, input, output: phaseOutput, compose: async ctx => {
  const script = ctx.input.script;
  const human = script.human ? await ctx.wait('human-answer', z.strictObject({ answer: z.string() })) : null;
  const humanAnswer = human?.answer ?? null;
  const implemented = await ctx.phase(implement, `${ctx.runId}:implement`, { humanAnswer }, hostFor(script.implement, audit));

  if (!implemented.qualified) throw Error('Implementation unqualified');

  const reviewed = await ctx.phase(review, `${ctx.runId}:review`, { humanAnswer, implementation: implemented }, hostFor(script.review, audit));

  if (!reviewed.qualified) throw Error('Review unqualified');

  return phaseOutput.parse(reviewed);
    } });
  const deliveryWorkflow = defineFactory({ id: 'factory-delivery', version: 'v1', input: parentInput, output: parentOutput, compose: async ctx => {
  // Both admissions are durable BEFORE either join. Durable primitives are not Promise.all'ed.
  const a = await ctx.start('A', feature, { script: ctx.input.children.A });
  const b = await ctx.start('B', feature, { script: ctx.input.children.B });
  const ar = await ctx.join(a);
  const br = await ctx.join(b);

  await ctx.check('check', () => { if (!ar.qualified || !br.qualified) throw Error('Check failed');

        return true; });
  // Explicit workflow boundary lets the test exercise a transport retry separately.
  await ctx.wait('notify-permission', z.strictObject({}));
  await ctx.effect('notify', async step => {
    const key = `${ctx.runId}:${step.id}`;
    const response = await fetch(`${process.env.FACTORY_SINK}/notify`, { method: 'POST', headers: { 'idempotency-key': key }, body: JSON.stringify({ notes: [ar.note, br.note] }), signal: AbortSignal.timeout(5000) });

    if (!response.ok) throw Error('Notification unacknowledged');

    return z.strictObject({ key: z.string(), reconciled: z.boolean() }).parse(await response.json());
  }, { retry: { maxAttempts: 2, baseMs: 1, backoff: 'fixed' } });

  return parentOutput.parse({ done: true, notes: [ar.note, br.note] });
    } });

  return defineWorkflowRuntime({ store, defaultLeaseMs: 3000, workflows: {
  'factory-delivery': { version: 'v1', load: async () => deliveryWorkflow },
  'factory-feature': { version: 'v1', load: async () => featureWorkflow },
    } });
}

export const parentInput = z.strictObject({ children: z.strictObject({ A: childScript, B: childScript }) });
export const parentOutput = z.strictObject({ done: z.literal(true), notes: z.array(z.string()).length(2) });
