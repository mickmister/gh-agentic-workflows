// Canonical browser-safe record scope/layout. Credential bytes/types never enter identity.
import { z } from 'zod';
import { name } from './contracts.ts';
import { remoteDigest } from './remote-json.ts';

export const remoteScopeFields = {
  installationId: z.number().int().positive().optional(),
  workspaceRef: z.string().regex(/^ws-[a-f0-9]{32}$/).optional(), accountScope: name.optional(), engagement: z.string().min(1).max(200).optional(),
};
export type RemoteScope = { installationId?: number; workspaceRef?: string; accountScope?: string; engagement?: string };

export function validRemoteScope(scope: RemoteScope) {
  return scope.installationId !== undefined ? Number.isSafeInteger(scope.installationId) && scope.installationId > 0 && scope.accountScope === undefined && scope.engagement === undefined && scope.workspaceRef === undefined
    : !!scope.accountScope && !!scope.engagement && /^ws-[a-f0-9]{32}$/.test(scope.workspaceRef ?? '');
}

export function remoteScopeIdentity(scope: RemoteScope): RemoteScope {
  if (!validRemoteScope(scope)) throw Error('Exact account or historical installation scope required');

  return scope.installationId !== undefined ? { installationId: scope.installationId } : { accountScope: scope.accountScope!, engagement: scope.engagement!, workspaceRef: scope.workspaceRef! };
}

export function sameRemoteScope(a: RemoteScope, b: RemoteScope) {
  return validRemoteScope(a) && validRemoteScope(b) && a.installationId === b.installationId && a.accountScope === b.accountScope && a.engagement === b.engagement && a.workspaceRef === b.workspaceRef;
}

export async function remoteRecordPrefix(prefix: string, scope: RemoteScope & { workspace: string; actor: string }) {
  if (!/^[a-zA-Z0-9][\w/-]{0,159}\/$/.test(prefix) || prefix.includes('..') || prefix.includes('//') || !scope.workspace || !/^github:\d+$/.test(scope.actor)) throw Error('Invalid remote storage scope');

  remoteScopeIdentity(scope);

  if (scope.installationId !== undefined) return `${prefix}remote-v1/${scope.installationId}/${await remoteDigest([scope.workspace, scope.actor])}/records/`;

  return `${prefix}remote-account-v1/${await remoteDigest([scope.accountScope, scope.engagement, scope.workspaceRef, scope.workspace, scope.actor])}/records/`;
}

export async function remoteExecutionId(scope: RemoteScope & { workspace: string; actor: string }, key: string) {
  remoteScopeIdentity(scope);

  return remoteDigest(scope.installationId !== undefined ? ['remote-v1', scope.workspace, scope.actor, key]
    : ['remote-account-v1', scope.accountScope, scope.engagement, scope.workspaceRef, scope.workspace, scope.actor, key]);
}

export function remoteRecordKey(prefix: string, id: string) {
  if (!/^[a-f0-9]{64}$/.test(id) || !prefix.endsWith('/records/')) throw Error('Invalid canonical remote record key');

  return `${prefix}${id}.json`;
}
