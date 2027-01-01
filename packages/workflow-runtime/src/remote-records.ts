// Node-only private S3 authority. The remote-v1 envelope is unchanged.
import { S3Client, GetObjectCommand, PutObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { z } from 'zod';
import { remoteScopeFields, sameRemoteScope } from '../../workflow-tools/src/remote-layout.ts';
import { name } from '../../workflow-tools/src/contracts.ts';
import { remoteRecordPrefix, stableJson, validateRemoteRecord, type RemoteRecord, type RemoteVersioned } from '../../workflow-tools/src/remote-contract.ts';
import type { RemoteRecords } from '../../workflow-tools/src/remote-services.ts';
import { authoringDraft, authoringEffect, type AuthoringDraft, type AuthoringEffect, type AuthoringStore } from '../../workflow-tools/src/remote-authoring.ts';

export const remoteStorage = z.strictObject({
  endpoint: z.string().url(), region: z.string().min(1), bucket: z.string().min(1),
  prefix: z.string().regex(/^[a-zA-Z0-9][\w/-]{0,159}\/$/).refine(value => !value.includes('//') && !value.includes('..')),
  workspace: name, actor: z.string().regex(/^github:\d+$/), ...remoteScopeFields,
  accessKeyId: z.string().min(1), secretAccessKey: z.string().min(1), sessionToken: z.string().min(1).optional(),
});
export type RemoteStorage = z.infer<typeof remoteStorage>;
export const remoteObjectLimit = 256000;
export const remotePageSize = 32;

/** Scope is selected by trusted connection/installation settings, never tool JSON.
 * LIST is authoritative over this exact scope, not a secondary index. */
export async function remoteNamespace(config: Pick<RemoteStorage, 'prefix' | 'installationId' | 'accountScope' | 'engagement' | 'workspaceRef' | 'workspace' | 'actor'>) {
  return (await remoteRecordPrefix(config.prefix, config)).slice(0, -'records/'.length);
}

export class RemoteS3Records implements RemoteRecords, AuthoringStore {
  readonly client: S3Client; readonly config: RemoteStorage; readonly signal?: AbortSignal;
  constructor(client: S3Client, config: RemoteStorage, signal?: AbortSignal) { this.client = client; this.config = config; this.signal = signal; }
  async namespace() { return remoteNamespace(this.config); }
  async key(id: string) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw Error('Invalid remote execution ID');

    return `${await this.namespace()}records/${id}.json`;
  }
  async assertScope(value: RemoteRecord) {
    if (value.actor !== this.config.actor || !sameRemoteScope(value, this.config) || value.specification.intent.workspace !== this.config.workspace)
      throw Error('Remote record outside configured storage scope');
  }
  async get(key: string) {
    this.signal?.throwIfAborted();
    let result;

    try { result = await this.client.send(new GetObjectCommand({ Bucket: this.config.bucket, Key: key }), { abortSignal: this.signal }); }
    catch (error) { if ((error as { name?: string }).name === 'NoSuchKey') return null;

      throw error; }

    if (!result.Body || !result.ETag) throw Error('Missing remote object body/version');

    const body = result.Body;

    const abort = () => { if ('destroy' in body) body.destroy(Error('Remote read canceled')); };

    this.signal?.addEventListener('abort', abort, { once: true });

    try {
      this.signal?.throwIfAborted();
      const chunks: Buffer[] = []; let bytes = 0;

      for await (const chunk of body as AsyncIterable<Uint8Array>) {
        this.signal?.throwIfAborted(); bytes += chunk.byteLength;
        chunks.push(Buffer.from(chunk));
      }

      return { text: Buffer.concat(chunks).toString('utf8'), version: result.ETag };
    } finally { this.signal?.removeEventListener('abort', abort);

      if ('destroy' in body) body.destroy(); }
  }
  async put(key: string, text: string, expected: string | null) {
    if (await this.client.config.maxAttempts() !== 1) throw Error('Remote conditional authority requires maxAttempts:1');

    this.signal?.throwIfAborted();

    try {
      const result = await this.client.send(new PutObjectCommand({ Bucket: this.config.bucket, Key: key, Body: text,
        ContentType: 'application/json', ...(expected === null ? { IfNoneMatch: '*' } : { IfMatch: expected }) }), { abortSignal: this.signal });

      if (!result.ETag) throw Error('Lost remote write acknowledgement; reconcile read-only');

      return result.ETag;
    } catch (error) {
      if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 412) return null;

      throw error; // No replay of 409, transport errors, or unknown acknowledgements.
    }
  }
  async read(id: string): Promise<RemoteVersioned | null> {
    const row = await this.get(await this.key(id));

    if (!row) return null;

    const value = await validateRemoteRecord(JSON.parse(row.text));

    await this.assertScope(value);

    if (value.id !== id) throw Error('Stored remote ID mismatch');

    return { value, version: row.version };
  }
  async replace(id: string, expected: string | null, raw: RemoteRecord): Promise<RemoteVersioned | null> {
    const value = await validateRemoteRecord(raw);

    await this.assertScope(value);

    if (value.id !== id) throw Error('Remote write ID mismatch');

    // On replacement, enforce immutable admission even for non-service writers.
    if (expected !== null) {
      const prior = await this.read(id);

      if (!prior || prior.version !== expected) return null;

      if (prior.value.specDigest !== value.specDigest || stableJson(prior.value.specification) !== stableJson(value.specification)
        || prior.value.phase === 'attempted' && value.phase !== 'attempted') throw Error('Immutable remote admission changed');

      if (prior.value.receipt.result?.remoteRunner && (stableJson(prior.value.receipt.result.remoteRunner) !== stableJson(value.receipt.result?.remoteRunner ?? null)
        || stableJson(prior.value.receipt.provider ?? null) !== stableJson(value.receipt.provider ?? null))) throw Error('Remote runner/provider identity is immutable');

      if (prior.value.receipt.state === 'completed' && stableJson(prior.value.receipt) !== stableJson(value.receipt)) throw Error('Remote completed result is immutable');
    }

    const version = await this.put(await this.key(id), stableJson(value), expected);

    return version ? { value, version } : null;
  }
  async page(scope: { workspace: string; actor: string }, cursor?: string) {
    if (scope.workspace !== this.config.workspace || scope.actor !== this.config.actor) throw Error('Discovery scope mismatch');

    const prefix = `${await this.namespace()}records/`;
    let token: string | undefined;

    if (cursor) {
      if (cursor.length > 8000) throw Error('Remote cursor exceeds bound');

      const parsed = z.strictObject({ scope: z.string(), token: z.string().min(1).max(6000) }).parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));

      if (parsed.scope !== prefix) throw Error('Foreign discovery cursor');

      token = parsed.token;
    }

    const result = await this.client.send(new ListObjectsV2Command({ Bucket: this.config.bucket, Prefix: prefix,
      MaxKeys: remotePageSize, ...(token ? { ContinuationToken: token } : {}) }), { abortSignal: this.signal });

    if ((result.Contents?.length ?? 0) > remotePageSize || result.IsTruncated && !result.NextContinuationToken) throw Error('Invalid bounded remote page');

    const rows: RemoteVersioned[] = [];

    for (const item of result.Contents ?? []) {
      const suffix = item.Key?.slice(prefix.length);

      if (!item.Key?.startsWith(prefix) || !suffix || !/^[a-f0-9]{64}\.json$/.test(suffix)) throw Error('Unexpected object in remote records namespace');

      const row = await this.read(suffix.slice(0, -5));

      if (!row) throw Error('Listed authoritative remote record disappeared');

      rows.push(row);
    }

    return { rows, ...(result.IsTruncated ? { cursor: Buffer.from(JSON.stringify({ scope: prefix, token: result.NextContinuationToken })).toString('base64url') } : {}) };
  }
  async authoringKey(kind: 'drafts' | 'effects', id: string) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw Error('Invalid authoring identity');

    return `${await this.namespace()}authoring/${kind}/${id}.json`;
  }
  async readDraft(id: string) {
    const row = await this.get(await this.authoringKey('drafts', id));

    return row ? authoringDraft.parse(JSON.parse(row.text)) : null;
  }
  async createDraft(id: string, value: AuthoringDraft) {
    return await this.put(await this.authoringKey('drafts', id), stableJson(authoringDraft.parse(value)), null) !== null;
  }
  async readEffect(id: string) {
    const row = await this.get(await this.authoringKey('effects', id));

    return row ? authoringEffect.parse(JSON.parse(row.text)) : null;
  }
  async createEffect(id: string, value: AuthoringEffect) {
    return await this.put(await this.authoringKey('effects', id), stableJson(authoringEffect.parse(value)), null) !== null;
  }
  destroy() { this.client.destroy(); }
}

export function createRemoteS3Records(raw: unknown, signal?: AbortSignal) {
  const config = remoteStorage.parse(raw), endpoint = new URL(config.endpoint);

  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash)
    throw Error('Explicit private HTTPS S3 endpoint required');

  return new RemoteS3Records(new S3Client({ endpoint: endpoint.href, region: config.region, forcePathStyle: true,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, ...(config.sessionToken ? { sessionToken: config.sessionToken } : {}) },
    maxAttempts: 1, requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED' }), config, signal);
}
