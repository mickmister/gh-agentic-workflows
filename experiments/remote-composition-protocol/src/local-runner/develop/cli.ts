import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { z } from 'zod';
import { inputSchema } from './contracts.js';

export { createDevelopWorkflow } from './workflow.js';
export type { DevelopPorts, DevelopInput, Work, Changes, Candidate, Check, Review } from './contracts.js';

/** Source repository input, NOT the provisioned task cwd. Host provisions, claims,
 * protects ports and drives the native workflow. One invocation; never resend.
 */
export type DevelopRequest = { runId: string; workspace: string; task: string };
const identity = { runId: z.string().min(1) };
const outcomeSchema = z.discriminatedUnion('status', [
  z.strictObject({ ...identity, status: z.literal('integrated'), commit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/) }),
  z.strictObject({ ...identity, status: z.literal('blocked') }),
  z.strictObject({ ...identity, status: z.literal('unknown') }),
]);

export type DevelopOutcome = z.infer<typeof outcomeSchema>;
export type DevelopHost = (input: DevelopRequest) => Promise<DevelopOutcome>;

export async function developCommand(args: string[], host?: DevelopHost): Promise<DevelopOutcome> {
  const values: Record<string, string> = {};

  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];

    if (!['--workspace', '--task'].includes(flag) || !value || flag in values) throw Error('Usage: alohak run develop --workspace <path> --task <text>');

    values[flag] = value;
  }

  if (!values['--workspace'] || !values['--task']) throw Error('Usage: alohak run develop --workspace <path> --task <text>');

  const source = inputSchema.pick({ workspace: true, task: true }).parse({ workspace: resolve(values['--workspace']), task: values['--task'] });

  if (!host) throw Error('Develop unavailable: no trusted workspace/agent host and claimed native drive wired. No task was started.');

  const runId = randomUUID();

  try {
    const result = outcomeSchema.safeParse(await host({ runId, ...source }));

    if (result.success && result.data.runId === runId) return result.data;
  } catch { /* Side effects may have happened. Never resend or expose host diagnostics. */ }

  return { runId, status: 'unknown' };
}
