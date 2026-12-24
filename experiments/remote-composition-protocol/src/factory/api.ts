import { z } from 'zod';
import type { BaseCtx, StepOptions } from '@tanstack/workflow-core';
import { createDefineWrapperWithContext, RpcFunctionsCollectorBase } from 'devframe/rpc';

export const phaseOutput = z.strictObject({ qualified: z.boolean(), note: z.string().min(1) });
export type PhaseOutput = z.infer<typeof phaseOutput>;
export const toolArgs = z.strictObject({ resource: z.string().min(1) });
export const toolOutput = z.strictObject({ text: z.string() });
export interface Tools { evidence_read(input: z.infer<typeof toolArgs>): Promise<z.infer<typeof toolOutput>> }
export interface Resource { path: string; text: string }
/** Adapter-neutral init: resources and authority are explicit, never host role-name dispatch. */
export interface AgentInit<O, I = unknown> {
  input: I; attempt: number;
  occurrence: string; session: string; prompt: Resource; skills: readonly Resource[];
  output: z.ZodType<O>; capabilities: readonly (keyof Tools)[]; tools: Tools;
}
export interface AgentAdapter { run<O, I>(init: AgentInit<O, I>): Promise<O> }
export interface AgentHost { adapter: AgentAdapter; audit: Audit; capabilities: readonly (keyof Tools)[]; allowed: readonly (keyof Tools)[] }
export const agentScript = z.strictObject({
  output: z.unknown(), calls: z.array(z.strictObject({ name: z.string(), args: z.unknown() })).default([]),
  transientFailures: z.number().int().min(0).max(4).default(0),
  omitTools: z.boolean().default(false), forbidTools: z.boolean().default(false),
});
export type AgentScript = z.infer<typeof agentScript>;
export const childScript = z.strictObject({ human: z.boolean().default(false), answer: z.string().default('approved'),
  implement: agentScript, review: agentScript });
export const scenarioSchema = z.strictObject({ A: childScript, B: childScript,
  loseNotificationAck: z.boolean().default(true), mutation: z.enum(['none','drop-early-result','missing-tools','omit-result-retention']).default('none') });
export type Scenario = z.infer<typeof scenarioSchema>;
const success = (note: string) => ({ output: { qualified: true, note }, calls: [{ name: 'evidence_read', args: { resource: 'task-source' } }] });

export const defaultScenario = (): Scenario => scenarioSchema.parse({ A: { implement: success('implemented A'), review: success('reviewed A') }, B: { implement: success('implemented B'), review: success('reviewed B') } });
export type Audit = (record: Record<string, unknown>) => Promise<void>;
interface ToolContext { occurrence: string; allowed: readonly string[]; audit: Audit }
const define = createDefineWrapperWithContext<ToolContext>();

export const evidenceReadDefinition = define({ name: 'evidence_read', type: 'query', args: [toolArgs] as const, returns: toolOutput,
  agent: { title: 'Read task evidence', description: 'Test-scoped source evidence read; not production authorization.', safety: 'read' },
  setup(context) { return { async handler(raw: z.infer<typeof toolArgs>) {
    const input = toolArgs.parse(raw);

    if (!context.occurrence || !context.allowed.includes('evidence_read')) throw Error('Forbidden tool');

    await context.audit({ kind: 'tool', occurrence: context.occurrence, name: 'evidence_read', input });

    return toolOutput.parse({ text: `fixture evidence: ${input.resource}` });
  } }; },
});

/** Uses actual Devframe collector/setup/handler, with strict validation at both boundaries. */
export async function bindTools(context: ToolContext): Promise<Tools> {
  const collector = new RpcFunctionsCollectorBase<{ evidence_read: Tools['evidence_read'] }, ToolContext>(context);

  collector.register(evidenceReadDefinition);
  const handler = await collector.getHandler('evidence_read');

  return { evidence_read: async input => toolOutput.parse(await handler(toolArgs.parse(input))) };
}

export class TransientAgentError extends Error {}
export type Durable = Pick<BaseCtx<unknown, unknown>, 'step' | 'waitForEvent'>;

export function agentPhase<I, O>(options: { key: string; prompt: Resource; skills: readonly Resource[]; input: z.ZodType<I>; output: z.ZodType<O>; maxAttempts: number }) {
  return async (ctx: Durable, occurrence: string, input: I, host: AgentHost): Promise<O> => {
    const retry: StepOptions = { retry: { maxAttempts: options.maxAttempts, baseMs: 1, backoff: 'fixed', shouldRetry: error => error instanceof TransientAgentError } };

    return ctx.step(options.key, async step => {
      const operationKey = `${occurrence}:${step.id}`;

      await host.audit({ kind: 'attempt', operationKey, attempt: step.attempt });
      const tools = await bindTools({ occurrence, allowed: host.allowed, audit: host.audit });

      return options.output.parse(await host.adapter.run({ occurrence, session: `${occurrence}:session`,
        input: options.input.parse(input), attempt: step.attempt,
        prompt: options.prompt, skills: options.skills, output: options.output, capabilities: host.capabilities, tools }));
    }, retry);
  };
}
