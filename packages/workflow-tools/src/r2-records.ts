import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { encodeRecord, decodeRecord, recordLimit, type Admission, type ConditionalRecords, type Versioned } from './admission.ts';

/** Trusted installation profile only. Client credentials never enter tool arguments or receipts.
 * The client MUST use maxAttempts:1: retrying a conditional write after lost acknowledgement
 * must not disguise an uncertain commit as an ordinary conflict.
 */
export class R2ExecutionRecords implements ConditionalRecords {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly scope: string;
  constructor(client: S3Client, bucket: string, scope: string) {
    this.client = client; this.bucket = bucket; this.scope = scope;
    if (!/^[a-zA-Z0-9][\w-]{0,159}$/.test(scope) || !bucket) throw new Error('Explicit installation scope required');
  }
  private key(id: string) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid execution handle');
    return `executions/${this.scope}/${id}.json`;
  }
  async read(id: string): Promise<Versioned | null> {
    let response;
    try { response = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.key(id) })); }
    catch (error) { if ((error as { name?: string }).name === 'NoSuchKey') return null; throw error; }
    if (!response.ETag || !response.Body) throw new Error('Missing conditional read receipt');
    const body = response.Body;
    try {
      if (response.ContentLength !== undefined && response.ContentLength > recordLimit) throw new Error('Record exceeds bound');
      const chunks: Uint8Array[] = []; let size = 0;
      for await (const chunk of body as AsyncIterable<Uint8Array>) {
        size += chunk.byteLength;
        if (size > recordLimit) throw new Error('Record stream exceeds bound');
        chunks.push(chunk);
      }
      const value = decodeRecord(Buffer.concat(chunks).toString('utf8'));
      if (value.receipt.id !== id) throw new Error('Stored handle mismatch');
      return { value, version: response.ETag };
    } finally { if ('destroy' in body) body.destroy(); }
  }
  async replace(id: string, expected: string | null, value: Admission): Promise<Versioned | null> {
    if (value.receipt.id !== id) throw new Error('Write handle mismatch');
    const Body = encodeRecord(value);
    try {
      const response = await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: this.key(id), Body,
        ContentType: 'application/json', ...(expected === null ? { IfNoneMatch: '*' } : { IfMatch: expected }) }));
      if (!response.ETag) throw new Error('Missing conditional write receipt; reload without replay');
      return { value: decodeRecord(Body), version: response.ETag };
    } catch (error) {
      if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 412) return null;
      throw error; // Includes 409, permission, timeout and transport failure. Never fail open.
    }
  }
}
export function createR2ExecutionRecords(config: { endpoint: string; bucket: string; scope: string;
  credentials: { accessKeyId: string; secretAccessKey: string } }) {
  const endpoint = new URL(config.endpoint);
  if (endpoint.protocol !== 'https:' || !endpoint.hostname.endsWith('.r2.cloudflarestorage.com') || endpoint.username || endpoint.password || endpoint.pathname !== '/') throw new Error('Expected configured R2 endpoint');
  return new R2ExecutionRecords(new S3Client({ endpoint: endpoint.href, region: 'auto', credentials: config.credentials, maxAttempts: 1 }), config.bucket, config.scope);
}
