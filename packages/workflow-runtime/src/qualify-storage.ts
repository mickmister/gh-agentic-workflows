import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { scopedStorage, deriveStorageCredentials, credentialProvider } from './r2-credentials.ts';

/** Explicit parent-only live qualification, NEVER part of unit tests or startup.
 * Creates at most four small scratch objects, no deletes/listing/real executions.
 * Provider denial is checked by actually attempting cross-prefix writes. */
export async function qualifyStorage(raw: unknown, env: NodeJS.ProcessEnv) {
  const config = scopedStorage.parse(raw), credentials = deriveStorageCredentials(config, env);
  const make = (kind: 'authority' | 'evidence') => new S3Client({ endpoint: config.endpoint, region: 'auto', maxAttempts: 1,
    credentials: credentialProvider(credentials[kind]), requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED' });
  const authority = make('authority'), evidence = make('evidence'), suffix = `qualification/${randomUUID()}.json`;
  const signal = AbortSignal.timeout(30000);
  const send = (client: S3Client, key: string, body: string, condition: { IfNoneMatch: '*' } | { IfMatch: string }) =>
    client.send(new PutObjectCommand({ Bucket: config.bucket, Key: key, Body: body, ...condition }), { abortSignal: signal });

  async function denied(action: () => Promise<unknown>, status: number) {
    try { await action(); } catch (error) {
      if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === status) return;

      throw Error(`Expected provider status ${status}; qualification uncertain`, { cause: error });
    }

    throw Error(`Provider did not enforce expected status ${status}`);
  }

  try {
    for (const [client, prefix] of [[authority, config.authorityPrefix], [evidence, config.evidencePrefix]] as const) {
      const key = prefix + suffix, created = await send(client, key, '"first"', { IfNoneMatch: '*' });

      if (!created.ETag) throw Error('Missing provider conditional receipt');

      await denied(() => send(client, key, '"duplicate"', { IfNoneMatch: '*' }), 412);
      const replaced = await send(client, key, '"second"', { IfMatch: created.ETag });

      if (!replaced.ETag) throw Error('Missing CAS receipt');

      await denied(() => send(client, key, '"stale"', { IfMatch: created.ETag! }), 412);
      const read = await client.send(new GetObjectCommand({ Bucket: config.bucket, Key: key }), { abortSignal: signal });

      if (await read.Body?.transformToString() !== '"second"') throw Error('Provider readback mismatch');
    }

    await denied(() => send(authority, config.evidencePrefix + suffix + '.cross', '"denied"', { IfNoneMatch: '*' }), 403);
    await denied(() => send(evidence, config.authorityPrefix + suffix + '.cross', '"denied"', { IfNoneMatch: '*' }), 403);
    // Expiry fail-closed is locally checked here. No claim of delayed live expiry verification.
    await credentialProvider(credentials.authority, () => credentials.authority.expiration.getTime())().then(
      () => { throw Error('Expired provider credentials accepted locally'); }, error => { if (!String(error).includes('expired')) throw error; });

    return { qualified: true, scratchSuffix: suffix, expiry: 'local-fail-closed-only', provider: 'own-prefix-read-write/cross-prefix-denial/create-only/CAS/stale-CAS' };
  } finally { authority.destroy(); evidence.destroy(); }
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  if (process.argv[2] !== '--parent-live-qualification' || !process.argv[3]?.startsWith('/'))
    throw Error('Explicit --parent-live-qualification and absolute scoped-storage JSON required');

  console.log(JSON.stringify(await qualifyStorage(JSON.parse(await readFile(process.argv[3], 'utf8')), process.env)));
}
