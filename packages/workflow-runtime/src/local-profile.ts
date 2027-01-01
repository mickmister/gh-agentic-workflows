import { z } from 'zod';
import { scopedWorkflowProfile, type WorkflowProfile } from './workflow-profile.ts';
import { sourceNetwork } from './local-network.ts';
import { sourceGrant } from './actions-profile.ts';

/** Trusted configuration file, never accepted as an MCP tool argument. */
export const localProfile = z.strictObject({
  kind: z.literal('local-host'), hostId: z.string().uuid(), execution: scopedWorkflowProfile,
  source: sourceGrant, network: sourceNetwork, model: z.string().min(1).max(160),
  checkout: z.string().startsWith('/'), directory: z.string().startsWith('/'), home: z.string().startsWith('/'),
  sourceCommit: z.string().regex(/^[a-f0-9]{40}$/),
  service: z.strictObject({ host: z.literal('127.0.0.1'), port: z.number().int().min(1024).max(65535), tokenVariable: z.string().regex(/^[A-Z][A-Z0-9_]+$/) }),
}).superRefine((p, c) => {
  if (p.execution.github || p.execution.definition.commit !== p.execution.runtime.commit
    || p.execution.definition.repository !== p.execution.runtime.repository
    || p.execution.definition.path !== 'agent-workflows/development/workflow.yml')
    c.addIssue({ code: 'custom', message: 'Local host requires co-pinned development without a GitHub identity' });

  if (p.network.repository !== p.source.repository || p.network.branch !== p.source.branch)
    c.addIssue({ code: 'custom', message: 'Source network grant must match exact repository/branch' });

  if (['read', 'edit', 'check', 'publish'].some(e => !p.source.effects.includes(e as never)))
    c.addIssue({ code: 'custom', message: 'Explicit development effect grants required' });
});
export type LocalProfile = z.infer<typeof localProfile>;
export type DevelopmentProfile = Pick<LocalProfile, 'source' | 'model'> & { execution: WorkflowProfile };
