import { readdir, lstat, readFile } from 'node:fs/promises';
import { readPrivateChunks } from './local-files.ts';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { verifyRetainedCaptures } from './remote-captures.ts';
import { remoteDigest, stableJson } from '../../workflow-tools/src/remote-contract.ts';
import type { RemoteS3Records } from './remote-records.ts';
import type { RemoteRunnerClaim } from './remote-receiver.ts';

export type RetainedFile = { path: string; bytes: number; digest: string; chunks?: string[];
  index?: { prefix: string; pages: number; digest: string } };

/** Reads additive v1 paged indexes as well as legacy inline chunk keys.
 * Page positions and a hash chain bind the entire ordered index to the manifest. */
export async function* retainedChunkKeys(store: Pick<RemoteS3Records, 'get'>, file: RetainedFile) {
  if (!file.index) { for (const key of file.chunks ?? []) yield key;

    return; }

  if (file.chunks || !Number.isSafeInteger(file.index.pages) || file.index.pages < 1) throw Error('Invalid evidence index');

  let previous = '';

  for (let i = 0; i < file.index.pages; i++) {
    const object = await store.get(`${file.index.prefix}${i}.json`);

    if (!object) throw Error('Missing evidence index page');

    const page = JSON.parse(object.text);

    if (page.version !== 1 || page.index !== i || page.previous !== previous || !Array.isArray(page.chunks)
      || page.chunks.length < 1 || page.chunks.length > 64 || page.chunks.some((key: unknown) => typeof key !== 'string')) throw Error('Invalid evidence index page');

    previous = await remoteDigest(page);

    // Validate final chain before yielding final page (consumers must drain).
    if (i === file.index.pages - 1 && previous !== file.index.digest) throw Error('Evidence index digest mismatch');

    for (const key of page.chunks) yield key as string;
  }
}

/** Private immutable evidence in bounded chunks and index pages. No public artifact upload. A
 * manifest is published only after exact bytes read back, never from green CI. */
export async function retainRemoteEvidence(store: RemoteS3Records, execution: string, claim: RemoteRunnerClaim, home: string) {
  if (!/^[a-f0-9]{64}$/.test(execution)) throw Error('Invalid retained execution');

  const prefix = `${await store.namespace()}evidence/${execution}/${claim.owner}/`;
  const files: RetainedFile[] = [];
  const started = Date.now();
  let total = 0, entries = 0, chunksWritten = 0, indexPages = 0, storedBytes = 0, writes = 0, reads = 0;
  const categories: Record<string, { files: number; bytes: number }> = {};
  let observedCommands = 0, commandDurationMs = 0;
  const retainedObjects = new Set<string>();
  const captureHashes = new Map<string, string>();
  const snapshot = (complete: boolean) => ({ rawBytes: total, storedBytes, storedObjects: retainedObjects.size, chunks: chunksWritten, indexPages, entries, categories,
    largest: [...files].sort((a, b) => b.bytes - a.bytes).slice(0, 10).map(({ path, bytes }) => ({ path, bytes })),
    operations: { writes, readbacks: reads, durationMs: Date.now() - started, observedCommands, commandDurationMs },
    readbackComplete: complete, retentionComplete: complete });

  try {
  // Preflight captures before uploading any part of their tree. Never traverse
  // arbitrary source outputs, caches or links as visual evidence.
  const captureRoot = join(home, 'source-captures');
  let captureInfo;

  try { captureInfo = await lstat(captureRoot); } catch (error: any) { if (error.code !== 'ENOENT') throw error; }

  if (captureInfo) {
    if (!captureInfo.isDirectory() || captureInfo.isSymbolicLink()) throw Error('Unsafe capture root');

    const invocations = await readdir(captureRoot);

    for (const invocation of invocations) {
      if (!/^check-[A-Za-z0-9]+$/.test(invocation)) throw Error('Unexpected capture invocation');

      for (const [path, digest] of await verifyRetainedCaptures(join(captureRoot, invocation), invocation)) captureHashes.set(`source-captures/${invocation}/${path}`, digest);
    }
  }

  async function immutable(key: string, value: unknown) {
    const text = stableJson(value);

    // An uncertain create is reconciled by exact immutable readback, never retry.
    writes++;

    try { await store.put(key, text, null); } catch { /* read-only reconciliation */ }

    reads++;
    const retained = await store.get(key);

    if (!retained || retained.text !== text) throw Error('Private evidence readback incomplete');

    if (!retainedObjects.has(key)) { storedBytes += Buffer.byteLength(text); retainedObjects.add(key); }

    return retained.version;
  }

  async function visit(relative: string) {
    const target = join(home, relative), info = await lstat(target);

    entries++;

    if (info.isSymbolicLink()) throw Error('Unsafe private evidence tree');

    if (info.isDirectory()) {
      for (const child of (await readdir(target)).sort()) await visit(relative ? `${relative}/${child}` : child);

      return;
    }

    // Live sockets are not evidence files and carry no recoverable content.
    if (info.isSocket()) return;

    const transcript = /^native\/[a-f0-9]{64}\/session\.jsonl$/.test(relative);

    if (!info.isFile() || info.nlink !== 1) throw Error('Unsafe private evidence file');

    if (relative.endsWith('.operation.json')) {
      const operation = JSON.parse(await readFile(target, 'utf8'));

      if (Number.isSafeInteger(operation.durationMs) && operation.durationMs >= 0) { observedCommands++; commandDurationMs += operation.durationMs; }
    }

    const chunks: string[] = [], raw = createHash('sha256'), encoded = createHash('sha256').update('{"base64":"');
    const indexPrefix = `${prefix}indexes/${await remoteDigest(relative)}/`;
    let bytes = 0, pages = 0, chain = '', carry = Buffer.alloc(0);

    const page = async () => {
      const value = { version: 1, index: pages, previous: chain, chunks: chunks.splice(0) };

      chain = await remoteDigest(value);
      await immutable(`${indexPrefix}${pages++}.json`, value); indexPages++;
    };

    for await (const part of readPrivateChunks(home, relative, new AbortController().signal, Infinity)) {
      bytes += part.length; total += part.length; raw.update(part);
      const data = Buffer.concat([carry, part]), end = data.length - data.length % 3;

      encoded.update(data.subarray(0, end).toString('base64')); carry = data.subarray(end);
      const value = { base64: part.toString('base64') }, key = `${prefix}chunks/${await remoteDigest(value)}.json`;

      await immutable(key, value); chunks.push(key); chunksWritten++;

      if (chunks.length === 64) await page();
    }

    encoded.update(carry.toString('base64')).update('"}');

    if (relative.startsWith('source-captures/') && captureHashes.get(relative) !== raw.digest('hex')) throw Error('Retained capture changed after validation');

    // Even sub-page transcripts must not contribute unbounded aggregate inline
    // keys to the object-framed manifest when many sessions are retained.
    if ((transcript || pages) && chunks.length) await page();

    const category = relative.split('/')[0];
    const item = categories[category] ??= { files: 0, bytes: 0 };

      item.files++; item.bytes += bytes;
    files.push({ path: relative, bytes, digest: encoded.digest('hex'), ...(pages ? { index: { prefix: indexPrefix, pages, digest: chain } } : { chunks }) });
  }

  await visit('');
  const manifest = { version: 1, execution, specDigest: claim.specDigest, owner: claim.owner, fence: claim.fence, files, bytes: total };
  const digest = await remoteDigest(manifest), key = `${prefix}manifest-${digest}.json`, version = await immutable(key, manifest);

  return { key, digest, version, files: files.length, bytes: total, usage: {
    ...snapshot(true), previews: 'Windows may clip; complete raw evidence retained privately',
    externalLimits: ['Enclosing execution deadline and cancellation', 'Actions lifetime, disk/memory and S3 service limits', 'Provider model limits; absent verified metadata Pi uses 128000 context/12000 output fallback'],
  } };
  } catch {
    // Return observed measurements even if no manifest can be authoritatively published.
    return { key: '', digest: '', version: '', files: files.length, bytes: total, usage: {
      ...snapshot(false), reason: 'Private evidence retention/readback incomplete; no complete manifest claimed',
    } };
  }
}
