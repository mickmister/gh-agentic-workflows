// Shared local MCP/CLI composition: one authenticated context per tool call.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { contextualWorkspace } from './remote-context.ts';
import { accountConnection, accountStorage, accountToken } from './remote-account-config.ts';
import { bindDiscoveredWorkspace } from './remote-workspace.ts';
import { createRemoteS3Records } from './remote-records.ts';
import { githubRemoteHost, remoteBinding } from '../../workflow-tools/src/remote-github.ts';
import { remoteServices } from '../../workflow-tools/src/remote-services.ts';
import { invoke } from '../../workflow-tools/src/definitions.ts';
import { validateRemoteDraft } from './remote-draft-validation.ts';

export const contextualStdioSettings = z.strictObject({ version: z.literal(2), connection: accountConnection, actor: z.string().regex(/^github:\d+$/) });

export async function contextualRemote(raw: unknown, env: NodeJS.ProcessEnv, cwd = process.cwd(), fetcher: typeof fetch = fetch,
  storeFactory = createRemoteS3Records, signal?: AbortSignal) {
  const timed = async <T>(phase: string, action: () => Promise<T>): Promise<T> => {
    const start = performance.now(); let ok = false;

    try { const value = await action();

      ok = true;

      return value; }
    finally { console.error(JSON.stringify({ admissionPhase: phase, durationMs: Math.round(performance.now() - start), ok })); }
  };

  const settings = contextualStdioSettings.parse(raw), attached = await timed('authenticated-discovery', () => contextualWorkspace(cwd, env, signal)), connection = settings.connection;
  const scope = { workspace: attached.context.workspace, engagement: attached.context.engagement, workspaceRef: attached.context.workspace_ref };
  const records = storeFactory({ ...accountStorage(connection, env), ...scope, actor: settings.actor, accountScope: connection.binding.accountScope });
  let first = true;

  return {
    async context(id: string, signal: AbortSignal) {
      const useInitial = first;

      first = false;
      const current = useInitial ? attached : await timed('authenticated-discovery', () => attached.current(signal));
      const binding = remoteBinding.parse({ ...connection.binding, ...scope });
      const host = githubRemoteHost({ async binding() { return binding; }, async token() { return accountToken(connection, env); },
        validateDraft: validateRemoteDraft, authoringStore: records,
        async resolveBinding(_context, input) {
          if (input.workflow !== 'development') return binding;

          const requested = Array.isArray(input.input.repos) ? input.input.repos : [];

          if (requested.some(member => !current.manifest.repositories.some(repo => repo.path === member))) throw Error('Source member denied');

          const manifest = { ...current.manifest, repositories: current.manifest.repositories.filter(repo => requested.includes(repo.path)) };

          return bindDiscoveredWorkspace({ ...connection.binding, engagement: scope.engagement, workspaceRef: scope.workspaceRef }, scope.workspace, manifest);
        },
        async workspaceBinding() { return { workspaceRef: scope.workspaceRef, engagement: scope.engagement, manifestVersion: current.manifestVersion, manifestCommit: current.manifestCommit }; },
        async thread() { return undefined; } }, fetcher);
      const resolve = host.resolve.bind(host), authorize = host.authorize.bind(host), dispatch = host.dispatch.bind(host);

      host.resolve = (...args) => timed('github-resolve', () => resolve(...args));
      host.authorize = (...args) => timed('github-authorize', () => authorize(...args));
      host.dispatch = (...args) => timed('dispatch', () => dispatch(...args));
      const scoped = { read: (...args: Parameters<typeof records.read>) => timed('s3-readback', () => records.read(...args)),
        replace: (...args: Parameters<typeof records.replace>) => timed('s3-persistence', () => records.replace(...args)), page: records.page.bind(records) };

      return { callId: id, actor: settings.actor, signal, services: remoteServices(scoped, host).services,
        async authorize() { signal.throwIfAborted(); } };
    },
    stop() { records.destroy(); },
  };
}

export async function invokeContextual(raw: unknown, env: NodeJS.ProcessEnv, cwd: string, tool: string, input: Record<string, unknown>,
  fetcher: typeof fetch = fetch, storeFactory = createRemoteS3Records, signal = new AbortController().signal) {
  const remote = await contextualRemote(raw, env, cwd, fetcher, storeFactory, signal);

  try { return await invoke(await remote.context(randomUUID(), signal), tool, input); }
  finally { remote.stop(); }
}
