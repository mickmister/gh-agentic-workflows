import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { openSync, writeFileSync, fsyncSync, closeSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Injectable at the syscall boundary; tests exercise the same persistence path as PUT.
export const disk = { openSync, writeFileSync, fsyncSync, closeSync };
export type Disk = typeof disk;

export function flushDirectory(path: string, io: Disk = disk) {
  const fd = io.openSync(path, 'r');

  try { io.fsyncSync(fd); } finally { io.closeSync(fd); }
}

export function createFlushed(path: string, bytes: string | Buffer, io: Disk = disk) {
  const fd = io.openSync(path, 'wx', 0o600);

  try { io.writeFileSync(fd, bytes); io.fsyncSync(fd); } finally { io.closeSync(fd); }

  flushDirectory(dirname(path), io);
}

export function objectKey(prefix: string, runId: string, attempt: string) {
  assert.match(runId, /^\d+$/); assert.match(attempt, /^\d+$/);
  assert(!prefix.startsWith('/') && !prefix.split('/').some(p => p === '..' || p === '.'));
  const clean = prefix.replace(/\/+$/, '');

  return `${clean ? `${clean}/` : ''}task-16a.12.7.22.10.9.5/${runId}/${attempt}/native-evidence.json.gz`;
}

export const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export type Storage = { put(input: Record<string, unknown>): Promise<unknown>; get(input: Record<string, unknown>): Promise<{ Body?: { transformToByteArray(): Promise<Uint8Array> } }> };

// No SDK exception or configuration is serialized, including on ambiguous outcomes.
export async function transfer(storage: Storage, bucket: string, key: string, bytes: Buffer, intent: string, io: Disk = disk) {
  const metadata = { key, length: bytes.length, sha256: hash(bytes) };

  // Persist operation-directory creation, sealed bytes, and exclusive intent before PUT.
  // Every failure here refuses the external write, even if a partial file remains.
  flushDirectory(dirname(dirname(intent)), io);
  createFlushed(join(dirname(intent), 'sealed.json.gz'), bytes, io);
  createFlushed(intent, JSON.stringify({ ...metadata, state: 'reconciliation-needed' }), io);

  try {
    await storage.put({ Bucket: bucket, Key: key, Body: bytes, ContentType: 'application/gzip', IfNoneMatch: '*', Metadata: { sha256: metadata.sha256 } });
    const result = await storage.get({ Bucket: bucket, Key: key });
    const actual = await result.Body!.transformToByteArray();

    assert.equal(actual.length, bytes.length);
    assert.equal(hash(actual), metadata.sha256);
    // The original intent is immutable, including after acknowledged readback.
    createFlushed(`${intent}.ack`, JSON.stringify({ ...metadata, state: 'readback-verified' }), io);
  } catch { throw new Error('Private retention requires exact-object reconciliation; do not replay.'); }

  return metadata;
}
