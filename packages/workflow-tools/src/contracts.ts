import { z } from 'zod';

export const commit = z.string().regex(/^[a-f0-9]{40}$/);
export const repository = z.string().regex(/^[\w.-]+\/[\w.-]+$/);
export const name = z.string().regex(/^[a-zA-Z0-9][\w.-]{0,159}$/);
export const path = z.string().min(1).max(1000).regex(/^[\w./-]+$/)
  .refine(value => !value.startsWith('/') && value.split('/').every(part => part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git'), 'Expected bounded relative path');
export const pin = z.strictObject({ repository, commit, path });
export const jsonObject = z.record(z.string(), z.json());
export const source = z.strictObject({ repo: name, repository, commit, base: commit.optional() });
export const sourceVector = z.array(source).max(16)
  .refine(items => new Set(items.map(item => item.repo)).size === items.length, 'Duplicate repository member');

// These are configurable deployment defaults, not fixed host methodology gates.
export const policies = z.strictObject({
  standaloneResult: z.enum(['receipt', 'authored']).default('receipt'),
  onboardingStorage: z.enum(['configured-store', 'deployment-store', 'explicit-store']).default('configured-store'),
  workflowPublication: z.enum(['explicit', 'pull-request', 'automatic']).default('explicit'),
});
export type Policies = z.infer<typeof policies>;
export function resolvePolicies(installation: Partial<Policies>, deployment: Partial<Policies> = {}): Policies {
  return policies.parse({ ...installation, ...deployment });
}

export const change = z.strictObject({ repo: name, base: commit, head: commit });
export const changes = z.array(change).min(1).max(16)
  .refine(items => new Set(items.map(item => item.repo)).size === items.length, 'Duplicate repository member');
export const reviewInput = z.strictObject({ task: z.string().min(1).max(24000), changes });
export const developmentInput = z.strictObject({ task: z.string().min(1).max(24000), repos: z.array(name).min(1).max(16) })
  .refine(value => new Set(value.repos).size === value.repos.length, 'Duplicate repository member');

export const intent = z.strictObject({ workspace: name, key: name, workflow: name, input: jsonObject });
export const descriptor = z.strictObject({
  id: name, title: z.string().min(1), definition: pin,
  interfaceEncoding: z.enum(['json-schema', 'spec-kit-native']).default('json-schema')
    .describe('Encoding of inputSchema/outputSchema: json-schema (legacy default when absent), or spec-kit-native declaration maps. Native maps must not be interpreted as JSON Schema; defer native validation to Spec Kit.'),
  inputSchema: jsonObject.describe('Input interface in interfaceEncoding; not necessarily JSON Schema.'),
  outputSchema: jsonObject.describe('Output interface in interfaceEncoding; not necessarily JSON Schema.'),
  capabilities: z.array(name), effects: z.enum(['read', 'source-write', 'publication', 'human-checkpoints', 'workflow-owned']),
  qualification: z.array(z.string()),
});
export const resolved = z.strictObject({
  intent, runtime: pin, definition: pin,
  sources: sourceVector,
  policies,
});
export const receipt = z.strictObject({
  id: z.string().min(1).max(200), workspace: name,
  state: z.enum(['dispatching', 'queued', 'running', 'waiting_for_human', 'completed', 'failed', 'canceled', 'uncertain']),
  resolved,
  provider: z.strictObject({ repository, runId: z.string(), attempt: z.number().int().positive(), job: z.string().optional() }).optional(),
  checkpoint: z.string().url().optional(),
  result: jsonObject.optional(),
});
export const handle = z.strictObject({ id: z.string().min(1).max(200) });
export type Intent = z.infer<typeof intent>;

/** Pure source-vector identity, including unchanged dependency context, without Node imports. */
export async function sourceVectorDigest(workspace: string, vector: z.infer<typeof resolved>['sources']): Promise<string> {
  const members = sourceVector.parse(vector).sort((a, b) => a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : 0);
  const stable = members.map(member => [member.repo, member.repository, member.base ?? null, member.commit]);
  const bytes = new TextEncoder().encode(JSON.stringify([name.parse(workspace), stable]));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
}
