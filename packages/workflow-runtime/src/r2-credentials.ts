import { createHash, createHmac } from 'node:crypto';
import { z } from 'zod';

/** R2 temporary credential JWT format documented by Cloudflare. Parent keys
 * belong only to the trusted host; derived secrets must never enter tool results. */
export const storagePrefix = z.string().min(2).max(300).regex(/^(?:[A-Za-z0-9_-]+\/)+$/);
export const scopedStorage = z.strictObject({
  endpoint: z.string().url(), accountId: z.string().regex(/^[a-f0-9]{32}$/),
  bucket: z.string().min(3).max(63).regex(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/),
  authorityPrefix: storagePrefix, evidencePrefix: storagePrefix,
  accessKey: z.string().regex(/^[A-Z][A-Z0-9_]+$/), secretKey: z.string().regex(/^[A-Z][A-Z0-9_]+$/),
  ttlSeconds: z.number().int().min(60).max(3600),
}).superRefine((value, ctx) => {
  const endpoint = new URL(value.endpoint);

  if (endpoint.protocol !== 'https:' || endpoint.hostname !== `${value.accountId}.r2.cloudflarestorage.com`
    || endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash || endpoint.port)
    ctx.addIssue({ code: 'custom', message: 'Exact account R2 endpoint required' });

  if (value.authorityPrefix.startsWith(value.evidencePrefix) || value.evidencePrefix.startsWith(value.authorityPrefix))
    ctx.addIssue({ code: 'custom', message: 'Authority/evidence prefixes must be disjoint' });
});
export type ScopedStorage = z.infer<typeof scopedStorage>;
export type TemporaryCredentials = { accessKeyId: string; secretAccessKey: string; sessionToken: string; expiration: Date };

export function deriveStorageCredentials(raw: ScopedStorage, env: NodeJS.ProcessEnv, now = Date.now()) {
  const config = scopedStorage.parse(raw);
  const accessKeyId = env[config.accessKey], parentSecret = env[config.secretKey];

  if (!accessKeyId || !parentSecret) throw new Error('Host R2 parent credentials required');

  const issued = Math.floor(now / 1000), expires = issued + config.ttlSeconds;
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

  function derive(prefix: string): TemporaryCredentials {
    const content = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
      sub: config.accountId, iss: accessKeyId, aud: new URL(config.endpoint).host, iat: issued, exp: expires,
      bucket: config.bucket, actions: ['GetObject', 'PutObject'], paths: { prefixPaths: [prefix], objectPaths: [] },
    })}`;
    const jwt = `${content}.${createHmac('sha256', parentSecret!).update(content).digest('base64url')}`;

    return { accessKeyId: accessKeyId!, secretAccessKey: createHash('sha256').update(jwt).digest('hex'),
      sessionToken: Buffer.from(`jwt/${jwt}`).toString('base64'), expiration: new Date(expires * 1000) };
  }

  return { authority: derive(config.authorityPrefix), evidence: derive(config.evidencePrefix) };
}

/** No refresh/retry across expiry: an uncertain authority write must be reconciled,
 * never silently sent again with newly derived credentials. */
export function credentialProvider(credentials: TemporaryCredentials, now = Date.now) {
  return async () => {
    if (!Number.isFinite(credentials.expiration.getTime()) || credentials.expiration.getTime() <= now() + 1000)
      throw new Error('Scoped R2 credentials expired; reconcile without replay');

    return { ...credentials, expiration: new Date(credentials.expiration) };
  };
}
