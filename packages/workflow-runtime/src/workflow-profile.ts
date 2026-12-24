import { z } from 'zod';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { pin, path, repository, name } from '../../workflow-tools/src/contracts.ts';
import { digest } from '../../workflow-tools/src/admission.ts';
import type { AgentTurnHost } from '../../workflow-tools/src/agent-invocation.ts';
import { createR2ExecutionRecords } from './r2-records.ts';
import { scopedStorage, deriveStorageCredentials } from './r2-credentials.ts';

const credential = z.string().regex(/^[A-Z][A-Z0-9_]{1,100}$/);
const common = {
  workspace: name, runtime: pin, definition: pin, resources: z.array(path).min(1).max(128),
  timeoutSeconds: z.number().int().min(60).max(21000), retentionReserveSeconds: z.number().int().min(30).max(600),
};
const github = z.strictObject({ repository, workflow: z.literal('workflow-dogfood.yml'), installationId: z.number().int().positive() });

/** Version 1 retains dedicated-bucket Actions semantics; never infer local identity. */
export const legacyWorkflowProfile = z.strictObject({
  ...common, version: z.literal(1), github,
  authority: z.strictObject({ provider: z.literal('r2'), endpoint: z.string().url(), bucket: name, scope: name,
    accessKey: credential, secretKey: credential, enforcement: z.literal('dedicated-bucket-credential') }),
  evidence: z.strictObject({ bucket: name, accessKey: credential, secretKey: credential, private: z.literal(true) }),
}).superRefine((value, context) => {
  if (value.authority.bucket === value.evidence.bucket || value.authority.accessKey === value.evidence.accessKey
    || value.authority.secretKey === value.evidence.secretKey)
    context.addIssue({ code: 'custom', message: 'Authority and evidence require separate restricted buckets/credentials' });

  if (value.github.repository !== value.runtime.repository)
    context.addIssue({ code: 'custom', message: 'Provider repository must match retained runtime' });
});
export const scopedWorkflowProfile = z.strictObject({
  version: z.literal(2), workspace: name, runtime: pin, definition: pin,
  resources: z.array(path).min(1).max(128),
  github: z.strictObject({ repository, workflow: z.literal('workflow-dogfood.yml'), installationId: z.number().int().positive() }).optional(),
  storage: scopedStorage,
  timeoutSeconds: z.number().int().min(60).max(21000), retentionReserveSeconds: z.number().int().min(30).max(600),
}).superRefine((value, context) => {
  if (value.storage.ttlSeconds < value.timeoutSeconds || value.retentionReserveSeconds >= value.timeoutSeconds)
    context.addIssue({ code: 'custom', message: 'Credential lifetime must cover execution and retention budget' });

  if (value.github && value.github.repository !== value.runtime.repository) context.addIssue({ code: 'custom', message: 'Provider repository must match retained runtime' });
});
export const workflowProfile = z.union([legacyWorkflowProfile, scopedWorkflowProfile]);
export type WorkflowProfile = z.infer<typeof workflowProfile>;
export type ScopedWorkflowProfile = z.infer<typeof scopedWorkflowProfile>;

/** Explicit normalized client binding; v1 still requires distinct actual secrets. */
export function profileStorage(profile: WorkflowProfile, env: NodeJS.ProcessEnv) {
  if (profile.version === 2) {
    const credentials = deriveStorageCredentials(profile.storage, env);

    return { endpoint: profile.storage.endpoint,
      authority: { bucket: profile.storage.bucket, prefix: profile.storage.authorityPrefix, credentials: credentials.authority },
      evidence: { bucket: profile.storage.bucket, prefix: profile.storage.evidencePrefix, credentials: credentials.evidence } };
  }

  const accessKeyId = env[profile.authority.accessKey], secretAccessKey = env[profile.authority.secretKey];
  const evidenceAccess = env[profile.evidence.accessKey], evidenceSecret = env[profile.evidence.secretKey];

  if (!accessKeyId || !secretAccessKey || !evidenceAccess || !evidenceSecret
    || accessKeyId === evidenceAccess || secretAccessKey === evidenceSecret)
    throw Error('Separate dedicated R2 authority and private evidence credentials must be configured');

  return { endpoint: profile.authority.endpoint,
    authority: { bucket: profile.authority.bucket, prefix: `executions/${profile.authority.scope}/`, credentials: { accessKeyId, secretAccessKey } },
    evidence: { bucket: profile.evidence.bucket, prefix: 'executions/', credentials: { accessKeyId: evidenceAccess, secretAccessKey: evidenceSecret } } };
}

export async function loadWorkflowProfile(file: string) {
  return workflowProfile.parse(JSON.parse(await readFile(file, 'utf8')));
}

export function profileRecords(profile: WorkflowProfile, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const storage = profileStorage(profile, env);

  return createR2ExecutionRecords({ endpoint: storage.endpoint, scope: profile.workspace,
    ...storage.authority, signal });
}

/** Read only the exact admitted Git object/resource allowlist, never caller CWD
 * or mutable working-tree bytes. Symlinks and submodules cannot supply resources. */
export function pinnedResources(checkout: string, profile: WorkflowProfile): AgentTurnHost['resource'] {
  const git = (args: string[]) => execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8', maxBuffer: 256000, env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' } });

  return async (parent, ref) => {
    path.parse(ref);
    const definition = parent.value.receipt.resolved.definition;

    if (digest(definition) !== digest(profile.definition) || !profile.resources.includes(ref)) throw new Error('Resource outside retained deployment closure');

    const mode = git(['ls-tree', definition.commit, '--', ref]);

    if (!mode.startsWith('100644 blob ') || mode.trim().split('\n').length !== 1) throw new Error('Resource must be a regular pinned Git blob');

    return { pin: { ...definition, path: ref }, text: git(['show', `${definition.commit}:${ref}`]) };
  };
}
