import { z } from 'zod';
import { readFile } from 'node:fs/promises';
import { workflowProfile } from './workflow-profile.ts';
import { repository, name } from '../../workflow-tools/src/contracts.ts';

export const sourceGrant = z.strictObject({ member: name, repository,
  branch: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/).refine(v => !v.includes('..') && !v.endsWith('/') && !v.endsWith('.lock')),
  effects: z.array(z.enum(['read', 'edit', 'check', 'publish'])).min(1),
  check: z.array(z.string().min(1).max(500)).min(1).max(32),
});
export const actionsProfile = z.strictObject({
  execution: workflowProfile.transform((value, ctx) => {
    if (!value.github) { ctx.addIssue({ code: 'custom', message: 'Actions requires explicit GitHub binding' });

      return z.NEVER; }

    return { ...value, github: value.github };
  }), appId: z.number().int().positive(),
  dispatchBranch: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/).refine(v => !v.includes('..') && !v.endsWith('/')),
  members: z.array(z.string().regex(/^\d+$/)).min(1), origins: z.array(z.string().url()).min(1),
  source: sourceGrant, model: z.string().min(1).max(160),
  service: z.strictObject({ host: z.literal('127.0.0.1'), port: z.number().int().min(1024).max(65535) }),
}).superRefine((p, c) => {
  if (p.execution.runtime.repository !== p.execution.definition.repository || p.execution.runtime.commit !== p.execution.definition.commit)
    c.addIssue({ code: 'custom', message: 'This runner requires co-pinned runtime and deployment' });

  if (p.execution.definition.path !== 'agent-workflows/development/workflow.yml') c.addIssue({ code: 'custom', message: 'Only qualified development deployment supported' });

  if (['read', 'edit', 'check', 'publish'].some(e => !p.source.effects.includes(e as never))) c.addIssue({ code: 'custom', message: 'Development requires explicit read/edit/check/publish grants' });
});
export type ActionsProfile = z.infer<typeof actionsProfile>;

export async function loadActionsProfile(file: string) { return actionsProfile.parse(JSON.parse(await readFile(file, 'utf8'))); }
