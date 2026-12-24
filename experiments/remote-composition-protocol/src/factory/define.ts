import { createWorkflow, type StepContext, type StepOptions } from '@tanstack/workflow-core';
import { z } from 'zod';
import type { AgentHost, Durable } from './api.js';
import { admit, join, type Call, type Ref } from './protocol.js';

export type Phase<I, O> = (ctx: Durable, occurrence: string, input: I, host: AgentHost) => Promise<O>;
/** User-facing composition scope. TanStack checkpoint/signal details stay inside the factory. */
export interface FactoryScope<I> {
  readonly input: I;
  readonly runId: string;
  start<CI, CO>(key: string, ref: Ref<CI, CO>, input: CI): Promise<Call<CO>>;
  join<O>(call: Call<O>): Promise<O>;
  phase<PI, O>(phase: Phase<PI, O>, occurrence: string, input: PI, host: AgentHost): Promise<O>;
  check<T>(key: string, check: () => T | Promise<T>): Promise<T>;
  wait<T>(name: string, schema: z.ZodType<T>): Promise<T>;
  effect<T>(key: string, run: (step: StepContext) => T | Promise<T>, options?: StepOptions): Promise<T>;
}

/** Typed schema validation is explicit even if underlying builder behavior changes. */
export function defineFactory<I, O>(definition: {
  id: string; version: string; input: z.ZodType<I>; output: z.ZodType<O>;
  compose(scope: FactoryScope<I>): Promise<O>;
}) {
  return createWorkflow({ id: definition.id, version: definition.version, input: definition.input, output: definition.output }).handler(async ctx => {
    const input = definition.input.parse(ctx.input);
    const scope: FactoryScope<I> = {
      input, runId: ctx.runId,
      start: (key, ref, value) => admit(ctx, ctx.runId, key, ref, value),
      join: call => join(ctx, call),
      phase: (phase, occurrence, input, host) => phase(ctx, occurrence, input, host),
      check: (key, check) => ctx.step(key, check),
      wait: (name, schema) => ctx.waitForEvent(name, { schema }),
      effect: (key, run, options) => ctx.step(key, run, options),
    };

    return definition.output.parse(await definition.compose(scope));
  });
}
