import { contextualRemote } from './remote-contextual.ts';
import { readFile, lstat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { remoteBinding, githubRemoteHost } from '../../workflow-tools/src/remote-github.ts';
import { sameRemoteScope, threadContext } from '../../workflow-tools/src/remote-contract.ts';
import { remoteServices } from '../../workflow-tools/src/remote-services.ts';
import { connectRemoteStdio } from '../../workflow-tools/src/remote-stdio.ts';
import { createRemoteS3Records, remoteStorage } from './remote-records.ts';
import { validateRemoteDraft } from './remote-draft-validation.ts';

export const remoteStdioSettings = z.strictObject({ version: z.literal(1), binding: remoteBinding,
  actor: z.string().regex(/^github:\d+$/), tokenEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  storage: remoteStorage.omit({ accessKeyId: true, secretAccessKey: true, sessionToken: true }),
  accessKeyEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/), secretKeyEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  sessionTokenEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/).optional(), thread: threadContext.optional(),
});

export async function startContextualStdio(raw: unknown, env: NodeJS.ProcessEnv, cwd = process.cwd(), fetcher: typeof fetch = fetch, signal?: AbortSignal) {
  const remote = await contextualRemote(raw, env, cwd, fetcher, undefined, signal);

  try {
    const handle = await connectRemoteStdio((id, signal) => remote.context(id, signal));

    return { async stop() { try { await handle.stop(); } finally { remote.stop(); } } };
  } catch (error) { remote.stop();

    throw error; }
}

export async function startRemoteStdio(file: string, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  const info = await lstat(file);

  if (!info.isFile() || info.isSymbolicLink() || info.size > 64000 || (info.mode & 0o077) !== 0) throw Error('Remote settings must be a private mode-0600 bounded regular file');

  const raw = JSON.parse(await readFile(file, 'utf8'));

  if (raw.version === 2) return startContextualStdio(raw, env, undefined, undefined, signal);

  const settings = remoteStdioSettings.parse(raw);

  if (settings.actor !== settings.storage.actor || settings.binding.workspace !== settings.storage.workspace || !sameRemoteScope(settings.binding, settings.storage)) throw Error('Remote settings binding/storage scope mismatch');

  const secret = (key: string) => { const value = env[key];

    if (!value) throw Error(`Missing remote credential environment variable: ${key}`);

    return value; };

  const token = secret(settings.tokenEnv);
  const records = createRemoteS3Records({ ...settings.storage, accessKeyId: secret(settings.accessKeyEnv), secretAccessKey: secret(settings.secretKeyEnv),
    ...(settings.sessionTokenEnv ? { sessionToken: secret(settings.sessionTokenEnv) } : {}) });

  try {
    const handle = await connectRemoteStdio(async (_id, signal) => {
      const host = githubRemoteHost({ async binding() { return settings.binding; }, async token() { return token; }, async thread() { return settings.thread; }, validateDraft: validateRemoteDraft, authoringStore: records });

      return { callId: _id, actor: settings.actor, signal, services: remoteServices(records, host).services,
        async authorize() { signal.throwIfAborted(); } };
    });

    return { async stop() { try { await handle.stop(); } finally { records.destroy(); } } };
  } catch (error) { records.destroy();

    throw error; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const startup = new AbortController();
  const cancelStartup = () => startup.abort(Error('Remote stdio startup canceled'));

  process.once('SIGTERM', cancelStartup);
  process.once('SIGINT', cancelStartup);

  try {
    if (process.argv.length !== 3) throw Error('Usage: remote-stdio-main --account-env | <private-settings.json>');

    const handle = process.argv[2] === '--account-env' ? await startContextualStdio(JSON.parse(process.env.DEVFRAME_CONNECTION_JSON ?? 'null'), process.env, undefined, undefined, startup.signal)
      : await startRemoteStdio(process.argv[2], process.env, startup.signal);

    process.once('SIGTERM', () => { void handle.stop(); });
    process.once('SIGINT', () => { void handle.stop(); });
  } catch (error) { console.error(error instanceof Error ? error.message : 'Remote stdio setup failed'); process.exitCode = 1; }
  finally { process.removeListener('SIGTERM', cancelStartup); process.removeListener('SIGINT', cancelStartup); }
}
