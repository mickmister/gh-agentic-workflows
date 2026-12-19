import { z } from 'zod';
import { name, path } from './contracts.ts';

/** Browser-safe scalar contract. Authority, native paths, socket and tokens are host-only. */
export const agentInvocationInput = z.strictObject({
  execution_ref: z.string().regex(/^[a-f0-9]{64}$/),
  invocation_key: name, logical_generation: name,
  // oxlint-disable-next-line no-control-regex -- model identities exclude ASCII controls by protocol.
  harness: name, model: z.string().min(1).max(200).regex(/^[^\s\x00-\x1f]+$/),
  prompt_ref: path,
  payload: z.string().default(''),
  session_ref: z.union([z.literal(''), z.string().regex(/^session:[a-f0-9]{64}$/)]).default(''),
  result_schema_ref: z.union([z.literal(''), path]).default(''),
  tool_policy_ref: z.union([z.literal(''), path]).default(''),
});
export const agentInvocationOutput = z.strictObject({
  session_ref: z.string().regex(/^session:[a-f0-9]{64}$/),
  text: z.string(), result: z.json(),
  result_receipt: z.json().nullable().default(null),
  output_status: z.enum(['inline', 'overflow']).default('inline'),
  output_evidence: z.strictObject({
    text_bytes: z.number().int().nonnegative().safe(), text_sha256: z.string().regex(/^[a-f0-9]{64}$/),
    result_bytes: z.number().int().nonnegative().safe(), result_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  }).nullable().default(null),
  validation: z.enum(['not-requested', 'valid', 'invalid']).default('not-requested'),
  validation_error: z.string().max(2000).default(''),
}).superRefine((value, context) => {
  if (value.output_status === 'inline' ? !value.text.trim() : value.text !== '' || value.result !== null || !value.output_evidence)
    context.addIssue({ code: 'custom', message: 'Inline output requires nonempty prose; overflow requires unavailable inline text/result and exact evidence' });
});
export type AgentInvocationInput = z.infer<typeof agentInvocationInput>;
