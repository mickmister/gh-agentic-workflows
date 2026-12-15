// Browser-safe remote execution contract. No local-host/profile dependency.
import { z } from 'zod';
export { sourceSubmission, submissionIdentity, bundleReview, type SourceSubmission } from './source-submission.ts';
import { intent, name, pin, repository, commit, path, resolved, receipt } from './contracts.ts';

export const remoteTools = ['workflow_list', 'workflow_describe', 'workflow_validate', 'workflow_run', 'workflow_status', 'workflow_evidence'] as const;
export const threadContext = z.strictObject({
  // Logical identity survives storage import; no storage locator or document snapshot.
  id: z.string().uuid(),
  causes: z.array(z.string().min(1).max(2000)).max(32),
  goal: z.strictObject({ id: name, revision: z.string().min(1).max(200), node: name, generation: name }).optional(),
  process: name.optional(), checkpoint: z.string().min(1).max(2000).optional(),
  response: z.string().min(1).max(2000).optional(), action: name.optional(),
});
// Optional additive v1 field: old records remain readable but cannot execute
// until they contain admitted native settings. Current defaults never fill history.
export const remoteExecutionSettings = z.strictObject({
  adapter: z.enum(['git-development', 'native-read']).optional(),
  model: z.string().min(1).max(160), timeoutSeconds: z.number().int().min(60).max(21000),
  sources: z.array(z.strictObject({ member: name, repository, branch: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/)
    .refine(value => !value.includes('..') && !value.endsWith('/') && !value.endsWith('.lock')),
    check: z.array(z.string().min(1).max(2000)).min(1).max(32) })).max(16),
});
export const remoteSpecification = z.strictObject({
  version: z.literal(1), intent,
  deployment: z.strictObject({ repository, ref: z.string().min(1).max(200), commit, workflow: path }),
  // Runtime and receiving deployment are deliberately independent.
  runtime: pin, definition: pin, resources: z.array(pin).max(128),
  resolved,
  thread: threadContext.optional(), execution: remoteExecutionSettings.optional(),
}).superRefine((value, context) => {
  if (stableJson(value.intent) !== stableJson(value.resolved.intent))
    context.addIssue({ code: 'custom', message: 'Resolved intent mismatch' });
  if (stableJson(value.runtime) !== stableJson(value.resolved.runtime) || stableJson(value.definition) !== stableJson(value.resolved.definition))
    context.addIssue({ code: 'custom', message: 'Resolved pins mismatch' });
  if (new Set(value.resources.map(item => item.path)).size !== value.resources.length)
    context.addIssue({ code: 'custom', message: 'Duplicate/ambiguous resource path' });
  if (value.execution?.adapter === 'native-read' && value.resolved.sources.length !== 0)
    context.addIssue({ code: 'custom', message: 'Read-only native graph cannot carry source effects' });
  if (value.execution?.adapter === 'git-development' && value.resolved.sources.length === 0)
    context.addIssue({ code: 'custom', message: 'Git development requires source members' });
  if (value.execution && (new Set(value.execution.sources.map(item => item.member)).size !== value.execution.sources.length
    || value.execution.sources.length !== value.resolved.sources.length
    || value.execution.sources.some(item => !value.resolved.sources.some(source => source.repo === item.member && source.repository === item.repository))))
    context.addIssue({ code: 'custom', message: 'Native execution source settings mismatch' });
});
export const remoteRecord = z.strictObject({
  version: z.literal(1), id: z.string().regex(/^[a-f0-9]{64}$/), actor: z.string().regex(/^github:\d+$/),
  installationId: z.number().int().positive(), specDigest: z.string().regex(/^[a-f0-9]{64}$/),
  phase: z.enum(['known-unsent', 'attempted']), specification: remoteSpecification, receipt,
});
export type RemoteSpecification = z.infer<typeof remoteSpecification>;
export type RemoteRecord = z.infer<typeof remoteRecord>;
export type RemoteVersioned = { value: RemoteRecord; version: string };
export type RemoteThread = z.infer<typeof threadContext>;

export function stableJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) throw Error('Expected JSON');
  const object = value as Record<string, unknown>;
  return '{' + Object.keys(object).sort().map(key => JSON.stringify(key) + ':' + stableJson(object[key])).join(',') + '}';
}
export async function remoteDigest(value: unknown) {
  const bytes = new TextEncoder().encode(stableJson(value));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
}
export async function validateRemoteRecord(raw: unknown): Promise<RemoteRecord> {
  const value = remoteRecord.parse(raw), spec = value.specification;
  if (value.id !== await remoteDigest(['remote-v1', spec.intent.workspace, value.actor, spec.intent.key])
    || value.specDigest !== await remoteDigest(spec) || value.receipt.id !== value.id
    || value.receipt.workspace !== spec.intent.workspace || stableJson(value.receipt.resolved) !== stableJson(spec.resolved))
    throw Error('Remote record integrity mismatch');
  return value;
}
