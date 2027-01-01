import { z } from 'zod';
import { agentPhase, phaseOutput, type AgentInit, type Tools, type Durable } from '../../src/factory/api.js';
import { admit, type Ref } from '../../src/factory/protocol.js';
import { defineFactory } from '../../src/factory/define.js';

// Compiled but never executed. An unused @ts-expect-error is a failing build.
export function staticControls(tools: Tools, ctx: Durable, init: AgentInit<z.infer<typeof phaseOutput>>) {
  // @ts-expect-error tool resource must be string
  tools.evidence_read({ resource: 7 });
  // @ts-expect-error excess tool arguments are forbidden
  tools.evidence_read({ resource: 'source', admin: true });
  // @ts-expect-error tool is not injected/declared
  tools.workflow_publish({});
  const ref: Ref<{ task: string }, { qualified: boolean }> = { id: 'typed', version: 'v1', input: z.strictObject({ task: z.string() }), output: z.strictObject({ qualified: z.boolean() }) };

  // @ts-expect-error wrong workflow input
  admit(ctx, 'parent', 'key', ref, { task: 7 });
  // @ts-expect-error output schema statically returns qualified:boolean
  const output: { qualified: string } = init.output.parse({ qualified: true, note: 'ok' });

  void output;
  defineFactory({ id: 'invalid', version: 'v1', input: z.strictObject({}), output: phaseOutput,
    // @ts-expect-error factory composition must return declared boolean output
    compose: async () => ({ qualified: 'yes', note: 'invalid' }),
  });
  // @ts-expect-error resource must include workflow-owned text
  agentPhase({ key: 'phase', prompt: { path: 'only-path' }, skills: [], input: z.strictObject({ task: z.string() }), output: phaseOutput, maxAttempts: 2 });
  const typedPhase = agentPhase({ key: 'typed', prompt: { path: 'owned', text: 'owned text' }, skills: [], input: z.strictObject({ humanAnswer: z.string(), implementation: phaseOutput }), output: phaseOutput, maxAttempts: 1 });

  // @ts-expect-error phase context preserves exact human answer and prior output types
  typedPhase(ctx, 'typed', { humanAnswer: 7, implementation: { qualified: 'yes', note: 'invalid' } }, { adapter: { run: async init => init.output.parse({}) }, audit: async () => {}, capabilities: [], allowed: [] });
}
