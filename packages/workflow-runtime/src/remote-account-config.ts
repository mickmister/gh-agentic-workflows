import { z } from 'zod';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { installationBinding } from './remote-workspace.ts';
import { remoteStorage } from './remote-records.ts';

// ONE shared policy; no workspace, engagement default, target selector or credentials.
export const accountConnection = z.strictObject({
  binding: installationBinding.omit({ installationId: true, appId: true, engagement: true, workspaceRef: true }).extend({ accountScope: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/) }),
  storage: remoteStorage.omit({ workspace: true, actor: true, installationId: true, accountScope: true, engagement: true, workspaceRef: true,
    accessKeyId: true, secretAccessKey: true, sessionToken: true, endpoint: true, region: true, bucket: true }),
  credential: z.union([z.strictObject({ kind: z.literal('env'), name: z.string().regex(/^[A-Z][A-Z0-9_]*$/) }), z.strictObject({ kind: z.literal('gh-oauth') })]),
});

/** Private credential selection. Never fallback or propagate subprocess output/errors. */
export async function accountToken(connection: z.infer<typeof accountConnection>, env: NodeJS.ProcessEnv) {
  if (connection.credential.kind === 'env') {
    const token = env[connection.credential.name];

    if (!token) throw Error('Selected account credential unavailable; no implicit fallback');

    return token;
  }

  try {
    const result = await promisify(execFile)('gh', ['auth', 'token', '--hostname', 'github.com'], {
      env: { PATH: env.PATH, HOME: env.HOME, GH_CONFIG_DIR: env.GH_CONFIG_DIR, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME,
        GH_TOKEN: env.GH_TOKEN, GITHUB_TOKEN: env.GITHUB_TOKEN }, timeout: 10000, maxBuffer: 16000 });
    const token = result.stdout.trim();

    if (!token || /\s/.test(token)) throw Error('Invalid credential');

    return token;
  } catch { throw Error('Selected gh-oauth credential unavailable; no implicit fallback'); }
}

export function accountStorage(connection: z.infer<typeof accountConnection>, env: NodeJS.ProcessEnv) {
  const required = (key: string) => { if (!env[key]) throw Error(`Missing selected account setting: ${key}`);

    return env[key]!; };

  return { ...connection.storage, endpoint: required('AWS_ENDPOINT_URL_S3'), region: required('AWS_DEFAULT_REGION'), bucket: required('S3_CACHE_BUCKET'),
    accessKeyId: required('AWS_ACCESS_KEY_ID'), secretAccessKey: required('AWS_SECRET_ACCESS_KEY'), ...(env.AWS_SESSION_TOKEN ? { sessionToken: env.AWS_SESSION_TOKEN } : {}) };
}
