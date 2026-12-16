import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { contextualWorkspace } from './remote-context.ts';
import { accountConnection, accountStorage } from './remote-account-config.ts';
import { bindDiscoveredWorkspace } from './remote-workspace.ts';
import { readFile, lstat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { remoteBinding, githubRemoteHost } from '../../workflow-tools/src/remote-github.ts';
import { stableJson, sameRemoteScope, threadContext } from '../../workflow-tools/src/remote-contract.ts';
import { remoteServices } from '../../workflow-tools/src/remote-services.ts';
import { connectRemoteStdio } from '../../workflow-tools/src/remote-stdio.ts';
import { createRemoteS3Records, remoteStorage } from './remote-records.ts';
export const remoteStdioSettings = z.strictObject({ version: z.literal(1), binding: remoteBinding,
  actor: z.string().regex(/^github:\d+$/), tokenEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  storage: remoteStorage.omit({ accessKeyId: true, secretAccessKey: true, sessionToken: true }),
  accessKeyEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/), secretKeyEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  sessionTokenEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/).optional(), thread: threadContext.optional(),
});
export const contextualStdioSettings = z.strictObject({ version: z.literal(2), connection: accountConnection, actor: z.string().regex(/^github:\d+$/) });
export async function startContextualStdio(raw: unknown, env: NodeJS.ProcessEnv, cwd = process.cwd(), fetcher: typeof fetch = fetch) {
  const settings = contextualStdioSettings.parse(raw), attached = await contextualWorkspace(cwd, env), connection = settings.connection;
  const selectedToken = async () => connection.credential.kind === 'env' ? env[connection.credential.name]
    : (await promisify(execFile)('gh', ['auth', 'token', '--hostname', 'github.com'], { env, timeout: 10000, maxBuffer: 16000 })).stdout.trim();
  if (!await selectedToken()) throw Error('Selected account credential unavailable; no implicit fallback');
  const initialBinding = bindDiscoveredWorkspace({ ...connection.binding, engagement: attached.context.engagement, workspaceRef: attached.context.workspace_ref }, attached.context.workspace, attached.manifest);
  const records = createRemoteS3Records({ ...accountStorage(connection, env), workspace: attached.context.workspace,
    actor: settings.actor, accountScope: initialBinding.accountScope, engagement: attached.context.engagement, workspaceRef: attached.context.workspace_ref });
  try {
    const handle = await connectRemoteStdio(async (id, signal) => {
      const current = await attached.current();
      const binding = bindDiscoveredWorkspace({ ...connection.binding, engagement: current.context.engagement, workspaceRef: current.context.workspace_ref }, current.context.workspace, current.manifest);
      const host = githubRemoteHost({ async binding() { const latest = await attached.current();
        const fresh = bindDiscoveredWorkspace({ ...connection.binding, engagement: latest.context.engagement, workspaceRef: latest.context.workspace_ref }, latest.context.workspace, latest.manifest);
        if (stableJson(fresh) !== stableJson(binding)) throw Error('Workspace manifest effect binding changed; retry with fresh context'); return fresh; }, async token() { const token = await selectedToken(); if (!token) throw Error('Selected credential unavailable'); return token; }, async thread() { return undefined; }, async workspaceBinding() { const latest = await attached.current();
        return { workspaceRef: latest.context.workspace_ref, engagement: latest.context.engagement, manifestVersion: latest.manifestVersion, manifestCommit: latest.manifestCommit }; } }, fetcher);
      return { callId: id, actor: settings.actor, signal, services: remoteServices(records, host).services,
        async authorize() { await attached.current(); signal.throwIfAborted(); } };
    });
    return { async stop() { try { await handle.stop(); } finally { records.destroy(); } } };
  } catch (error) { records.destroy(); throw error; }
}
export async function startRemoteStdio(file: string, env: NodeJS.ProcessEnv) {
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 64000 || (info.mode & 0o077) !== 0) throw Error('Remote settings must be a private mode-0600 bounded regular file');
  const raw = JSON.parse(await readFile(file, 'utf8'));
  if (raw.version === 2) return startContextualStdio(raw, env);
  const settings = remoteStdioSettings.parse(raw);
  if (settings.actor !== settings.storage.actor || settings.binding.workspace !== settings.storage.workspace
    || !sameRemoteScope(settings.binding, settings.storage)) throw Error('Remote settings binding/storage scope mismatch');
  const secret = (key: string) => { const value = env[key]; if (!value) throw Error(`Missing remote credential environment variable: ${key}`); return value; };
  const token = secret(settings.tokenEnv);
  const records = createRemoteS3Records({ ...settings.storage, accessKeyId: secret(settings.accessKeyEnv), secretAccessKey: secret(settings.secretKeyEnv),
    ...(settings.sessionTokenEnv ? { sessionToken: secret(settings.sessionTokenEnv) } : {}) });
  try {
    const handle = await connectRemoteStdio(async (_id, signal) => {
      const host = githubRemoteHost({ async binding() { return settings.binding; }, async token() { return token; }, async thread() { return settings.thread; } });
      return { callId: _id, actor: settings.actor, signal, services: remoteServices(records, host).services,
        async authorize() { signal.throwIfAborted(); } };
    });
    return { async stop() { try { await handle.stop(); } finally { records.destroy(); } } };
  } catch (error) { records.destroy(); throw error; }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw Error('Usage: remote-stdio-main --account-env | <private-settings.json>');
    const handle = process.argv[2] === '--account-env' ? await startContextualStdio(JSON.parse(process.env.DEVFRAME_CONNECTION_JSON ?? 'null'), process.env)
      : await startRemoteStdio(process.argv[2], process.env);
    process.once('SIGTERM', () => { void handle.stop(); });
    process.once('SIGINT', () => { void handle.stop(); });
  } catch (error) { console.error(error instanceof Error ? error.message : 'Remote stdio setup failed'); process.exitCode = 1; }
}
