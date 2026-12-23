import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
export const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export type Storage = { put(input: Record<string, unknown>): Promise<unknown>; get(input: Record<string, unknown>): Promise<{ Body?: { transformToByteArray(): Promise<Uint8Array> } }> };
// No SDK exception or configuration is serialized, including on ambiguous outcomes.
export async function transfer(storage: Storage, bucket: string, key: string, bytes: Buffer, intent: string) {
  const metadata = { key, length: bytes.length, sha256: hash(bytes) };
  writeFileSync(intent, JSON.stringify({ ...metadata, state: 'reconciliation-needed' }), { flag: 'wx', mode: 0o600 });
  try {
    await storage.put({ Bucket: bucket, Key: key, Body: bytes, ContentType: 'application/gzip', IfNoneMatch: '*', Metadata: { sha256: metadata.sha256 } });
    const result = await storage.get({ Bucket: bucket, Key: key });
    const actual = await result.Body!.transformToByteArray();
    assert.equal(actual.length, bytes.length);
    assert.equal(hash(actual), metadata.sha256);
    writeFileSync(intent, JSON.stringify({ ...metadata, state: 'readback-verified' }), { mode: 0o600 });
  } catch { throw new Error('Private retention requires exact-object reconciliation; do not replay.'); }
  return metadata;
}
