// Conditional R2 execution authority from preserved backend candidate 6ad1bff,
// extended with content-addressed checkpoint generations. Never use cache/B2
// configuration as an implicit authority or fall back to ordinary PUT.
import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { storagePrefix, credentialProvider, type TemporaryCredentials } from './r2-credentials.ts';
import { digest, encodeRecord, decodeRecord, recordLimit, type Admission, type ConditionalRecords, type Versioned } from '../../workflow-tools/src/admission.ts';
import { encodeCheckpoint, decodeCheckpoint, checkpointLimit, type Checkpoint, type CheckpointObjects } from '../../workflow-tools/src/recovery.ts';

export class R2ExecutionRecords implements ConditionalRecords, CheckpointObjects {
  private client: S3Client;
  private bucket: string;
  private prefix: string;
  private signal?: AbortSignal;
  constructor(client: S3Client, bucket: string, scope: string, signal?: AbortSignal, prefix = `executions/${scope}/`) {
    storagePrefix.parse(prefix);
    this.client = client; this.bucket = bucket; this.prefix = prefix; this.signal = signal;

    if (!/^[a-zA-Z0-9][\w-]{0,159}$/.test(scope) || !bucket) throw new Error('Explicit installation scope required');
  }
  destroy() { this.client.destroy(); }
  private key(id: string, checkpoint?: string) {
    if (!/^[a-f0-9]{64}$/.test(id) || checkpoint !== undefined && !/^[a-f0-9]{64}$/.test(checkpoint)) throw new Error('Invalid execution/checkpoint handle');

    return `${this.prefix}${id}${checkpoint ? `/checkpoints/${checkpoint}` : ''}.json`;
  }
  private async readObject(key: string, limit: number) {
    this.signal?.throwIfAborted();
    let response;

    try { response = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }), { abortSignal: this.signal }); }
    catch (error) { this.signal?.throwIfAborted();

      if ((error as { name?: string }).name === 'NoSuchKey') return null;

      throw error; }

    const body = response.Body;

    if (!body) throw new Error('Missing conditional read body');

    const abort = () => { if ('destroy' in body) body.destroy(new Error('Conditional read canceled')); };

    this.signal?.addEventListener('abort', abort, { once: true });

    try {
      this.signal?.throwIfAborted();

      if (!response.ETag) throw new Error('Missing conditional read receipt');

      if (response.ContentLength !== undefined && response.ContentLength > limit) throw new Error('Record exceeds bound');

      const chunks: Buffer[] = []; let size = 0;

      for await (const chunk of body as AsyncIterable<Uint8Array>) {
        this.signal?.throwIfAborted();
        size += chunk.byteLength;

        if (size > limit) throw new Error('Record stream exceeds bound');

        chunks.push(Buffer.from(chunk));
      }

      this.signal?.throwIfAborted();

      return { text: Buffer.concat(chunks).toString('utf8'), version: response.ETag };
    } catch (error) { this.signal?.throwIfAborted();

      throw error; }
    finally { this.signal?.removeEventListener('abort', abort);

      if ('destroy' in body) body.destroy(); }
  }
  private async putObject(key: string, body: string, expected: string | null) {
    // An SDK retry after an uncertain conditional commit must not turn it into a
    // clean 412. Only the caller's read-only reconciliation may decide what landed.
    if (await this.client.config.maxAttempts() !== 1) throw new Error('Conditional authority requires maxAttempts:1');

    this.signal?.throwIfAborted();

    try {
      const response = await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body,
        ContentType: 'application/json', ...(expected === null ? { IfNoneMatch: '*' } : { IfMatch: expected }) }), { abortSignal: this.signal });

      this.signal?.throwIfAborted();

      if (!response.ETag) throw new Error('Missing conditional write receipt; reconcile without replay');

      return response.ETag;
    } catch (error) {
      this.signal?.throwIfAborted();

      if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 412) return null;

      throw error; // 409, 501, permissions, timeout, transport: no unconditional retry.
    }
  }
  async read(id: string): Promise<Versioned | null> {
    const row = await this.readObject(this.key(id), recordLimit);

    if (!row) return null;

    const value = decodeRecord(row.text);

    if (value.receipt.id !== id) throw new Error('Stored handle mismatch');

    return { value, version: row.version };
  }
  async replace(id: string, expected: string | null, value: Admission): Promise<Versioned | null> {
    if (value.receipt.id !== id) throw new Error('Write handle mismatch');

    const body = encodeRecord(value), version = await this.putObject(this.key(id), body, expected);

    if (!version) return null;

    return { value: decodeRecord(body), version };
  }
  async readCheckpoint(execution: string, sha256: string) {
    const row = await this.readObject(this.key(execution, sha256), checkpointLimit);

    if (!row) return null;

    const value = decodeCheckpoint(row.text);

    if (value.execution !== execution || digest(value) !== sha256) throw new Error('Corrupt checkpoint identity/digest');

    return value;
  }
  async writeCheckpoint(value: Checkpoint) {
    const body = encodeCheckpoint(value), sha256 = digest(value);

    // An existing exact immutable object reconciles a lost acknowledgement. The
    // execution head still needs a separate fenced conditional publication.
    await this.putObject(this.key(value.execution, sha256), body, null);
    const retained = await this.readCheckpoint(value.execution, sha256);

    if (!retained || digest(retained) !== sha256) throw new Error('Checkpoint readback mismatch');
  }
}

export function createR2ExecutionRecords(config: { endpoint: string; bucket: string; scope: string; signal?: AbortSignal; prefix?: string;
  credentials: { accessKeyId: string; secretAccessKey: string } | TemporaryCredentials }) {
  const endpoint = new URL(config.endpoint);

  if (endpoint.protocol !== 'https:' || !endpoint.hostname.endsWith('.r2.cloudflarestorage.com') || endpoint.username || endpoint.password
    || endpoint.pathname !== '/' || endpoint.search || endpoint.hash) throw new Error('Expected explicit configured R2 endpoint');

  return new R2ExecutionRecords(new S3Client({ endpoint: endpoint.href, region: 'auto',
    credentials: 'sessionToken' in config.credentials ? credentialProvider(config.credentials) : config.credentials, maxAttempts: 1,
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED' }), config.bucket, config.scope, config.signal, config.prefix);
}
