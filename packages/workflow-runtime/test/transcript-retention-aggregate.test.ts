import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { retainRemoteEvidence, retainedChunkKeys } from '../src/remote-retention.ts';
import { remoteDigest } from '../../workflow-tools/src/remote-contract.ts';

test('30 sub-threshold transcript indexes fit production object frames and reconstruct exact bytes', async () => {
  const home = await mkdtemp(join(tmpdir(), 'transcript-aggregate-'));
  const objects = new Map<string, string>(), originals = new Map<string, Buffer>();
  const store: any = { namespace: async () => 'private/', put: async (key: string, text: string) => {
    assert(Buffer.byteLength(text) <= 256000, `Production object frame exceeded: ${Buffer.byteLength(text)}`);

    if (!objects.has(key)) objects.set(key, text);

      return 'v1';
  }, get: async (key: string) => objects.has(key) ? { text: objects.get(key)!, version: 'v1' } : null };

  try {
    for (let i = 0; i < 30; i++) {
      const origin = createHash('sha256').update(String(i)).digest('hex');
      const path = `native/${origin}/session.jsonl`, body = Buffer.alloc(3000000, i);

      await mkdir(join(home, 'native', origin), { recursive: true }); await writeFile(join(home, path), body);
      originals.set(path, body);
    }

    const receipt = await retainRemoteEvidence(store, 'e'.repeat(64), { owner: 'fixture', fence: 1, specDigest: 'd'.repeat(64) } as any, home);

    assert.equal(receipt.bytes, 90000000);
    const manifest = JSON.parse(objects.get(receipt.key)!);

    assert.equal(manifest.files.length, 30);

    for (const file of manifest.files) {
      assert.equal(file.index.pages, 1); assert.equal(file.chunks, undefined);
      const parts: Buffer[] = [];

      for await (const key of retainedChunkKeys(store, file)) parts.push(Buffer.from(JSON.parse(objects.get(key)!).base64, 'base64'));
      const actual = Buffer.concat(parts);

      assert.equal(actual.length, file.bytes); assert.deepEqual(actual, originals.get(file.path));
      assert.equal(await remoteDigest({ base64: actual.toString('base64') }), file.digest);
    }

    const file = manifest.files[0], pageKey = `${file.index.prefix}0.json`, saved = objects.get(pageKey)!;
    const page = JSON.parse(saved);

    page.chunks.reverse(); objects.set(pageKey, JSON.stringify(page));
    await assert.rejects(async () => { for await (const _ of retainedChunkKeys(store, file)) {} }, /digest mismatch/);
    objects.delete(pageKey);
    await assert.rejects(async () => { for await (const _ of retainedChunkKeys(store, file)) {} }, /Missing evidence index page/);
    const legacy: string[] = [];

    for await (const key of retainedChunkKeys(store, { path: 'legacy', bytes: 1, digest: '', chunks: ['old-key'] })) legacy.push(key);
    assert.deepEqual(legacy, ['old-key']);
  } finally { await rm(home, { recursive: true, force: true }); }
});
