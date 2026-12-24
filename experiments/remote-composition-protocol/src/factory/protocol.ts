import { z } from 'zod';
import type { WorkflowExecutionStore } from '@tanstack/workflow-runtime';
import type { Durable } from './api.js';

export async function rpc(path: string, args: unknown): Promise<unknown> {
  const response = await fetch(`${process.env.MODEL_URL}${path}`, { method: 'POST', body: JSON.stringify(args), signal: AbortSignal.timeout(10000) });
  const frame = z.object({ value: z.unknown().optional(), error: z.string().optional() }).parse(await response.json());

  if (!response.ok) throw Error(frame.error ?? 'RPC failed');

  return frame.value;
}

// Narrow existing test-owned RPC store transport, not a new authority or replay implementation.
export const store = new Proxy({}, { get: (_, method) => (...args: unknown[]) => rpc('/store', { method, args }) }) as WorkflowExecutionStore;
export interface Ref<I, O> { id: string; version: string; input: z.ZodType<I>; output: z.ZodType<O> }
export interface Call<O> { id: string; parent: string; key: string; output: z.ZodType<O> }
export const rowSchema = z.object({ id: z.string(), parent: z.string(), call_key: z.string(), ref: z.string(), input: z.unknown(),
  outcome: z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('ok'), value: z.unknown() }), z.strictObject({ kind: z.literal('failed'), error: z.strictObject({ message: z.string() }) })]).nullable() });
export const calls = async () => z.array(rowSchema).parse(await rpc('/calls', {}));
export const callId = (parent: string, key: string) => JSON.stringify([parent, key]);

export async function admit<I, O>(ctx: Durable, parent: string, key: string, ref: Ref<I, O>, input: I): Promise<Call<O>> {
  const value = ref.input.parse(input), id = callId(parent, key);

  await ctx.step(`call:${key}:admit`, () => rpc('/admit', { id, parent, key, ref: `${ref.id}@${ref.version}`, input: value }));

  return { id, parent, key, output: ref.output };
}

export async function join<O>(ctx: Durable, call: Call<O>): Promise<O> {
  await ctx.waitForEvent(`returned:${call.id}`);

  return ctx.step(`call:${call.key}:result`, async () => {
    const row = (await calls()).find(row => row.id === call.id);

    if (!row?.outcome) throw Error('Wake without retained result');

    if (row.outcome.kind === 'failed') throw Error(row.outcome.error.message);

    return call.output.parse(row.outcome.value);
  });
}
