import { readdir, lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { verifyRetainedCaptures } from './remote-captures.ts';
import { remoteDigest, stableJson } from '../../workflow-tools/src/remote-contract.ts';
import type { RemoteS3Records } from './remote-records.ts';
import type { RemoteRunnerClaim } from './remote-receiver.ts';
/** Bounded private immutable evidence chunks. No public artifact upload. A
 * manifest is published only after exact bytes read back, never from green CI. */
export async function retainRemoteEvidence(store: RemoteS3Records, execution: string, claim: RemoteRunnerClaim, home: string) {
  if (!/^[a-f0-9]{64}$/.test(execution)) throw Error('Invalid retained execution');
  const prefix = `${await store.namespace()}evidence/${execution}/${claim.owner}/`;
  const files: { path: string; bytes: number; digest: string; chunks: string[] }[] = [];
  let total = 0, entries = 0;
  const captureHashes = new Map<string, string>();
  // Preflight captures before uploading any part of their tree. Never traverse
  // arbitrary source outputs, caches or links as visual evidence.
  const captureRoot = join(home, 'source-captures');
  let captureInfo;
  try { captureInfo = await lstat(captureRoot); } catch (error: any) { if (error.code !== 'ENOENT') throw error; }
  if (captureInfo) {
    if (!captureInfo.isDirectory() || captureInfo.isSymbolicLink()) throw Error('Unsafe capture root');
    const invocations = await readdir(captureRoot);
    if (invocations.length > 64) throw Error('Too many retained capture checks');
    for (const invocation of invocations) {
      if (!/^check-[A-Za-z0-9]+$/.test(invocation)) throw Error('Unexpected capture invocation');
      for (const [path, digest] of await verifyRetainedCaptures(join(captureRoot, invocation), invocation)) captureHashes.set(`source-captures/${invocation}/${path}`, digest);
    }
  }
  async function immutable(key: string, value: unknown) {
    const text = stableJson(value);
    // An uncertain create is reconciled by exact immutable readback, never retry.
    try { await store.put(key, text, null); } catch { /* read-only reconciliation */ }
    const retained = await store.get(key);
    if (!retained || retained.text !== text) throw Error('Private evidence readback incomplete');
    return retained.version;
  }
  async function visit(relative: string) {
    const target = join(home, relative), info = await lstat(target);
    if (++entries > 1024 || info.isSymbolicLink()) throw Error('Unsafe/unbounded private evidence tree');
    if (info.isDirectory()) {
      for (const child of (await readdir(target)).sort()) await visit(relative ? `${relative}/${child}` : child);
      return;
    }
    // Live sockets are not evidence files and carry no recoverable content.
    if (info.isSocket()) return;
    if (!info.isFile() || info.size > 8_000_000 || (total += info.size) > 24_000_000) throw Error('Private evidence exceeds retention budget');
    const bytes = await readFile(target), digest = await remoteDigest({ base64: bytes.toString('base64') }), chunks: string[] = [];
    if (relative.startsWith('source-captures/') && captureHashes.get(relative) !== createHash('sha256').update(bytes).digest('hex')) throw Error('Retained capture changed after validation');
    for (let offset = 0; offset < bytes.length; offset += 64000) {
      const value = { base64: bytes.subarray(offset, offset + 64000).toString('base64') }, hash = await remoteDigest(value), key = `${prefix}chunks/${hash}.json`;
      await immutable(key, value); chunks.push(key);
    }
    files.push({ path: relative, bytes: bytes.length, digest, chunks });
  }
  await visit('');
  const manifest = { version: 1, execution, specDigest: claim.specDigest, owner: claim.owner, fence: claim.fence, files, bytes: total };
  const digest = await remoteDigest(manifest), key = `${prefix}manifest-${digest}.json`, version = await immutable(key, manifest);
  return { key, digest, version, files: files.length, bytes: total };
}
