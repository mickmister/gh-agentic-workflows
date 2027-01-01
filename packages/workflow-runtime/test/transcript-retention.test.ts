import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { retainRemoteEvidence, retainedChunkKeys } from '../src/remote-retention.ts';
import { remoteDigest } from '../../workflow-tools/src/remote-contract.ts';
import { readPrivateFile } from '../src/local-files.ts';

test('large native transcripts stream through paged immutable retention without consuming ordinary allowance', async () => {
  const home = await mkdtemp(join(tmpdir(), 'transcript-retention-'));
  const objects = new Map<string, string>();
  const store: any = { namespace: async () => 'private/', put: async (key: string, text: string) => {
    assert(Buffer.byteLength(text) <= 256000);

      if (!objects.has(key)) objects.set(key, text);

      return 'v1';
  }, get: async (key: string) => objects.has(key) ? { text: objects.get(key)!, version: 'v1' } : null };
  const claim: any = { owner: 'fixture', fence: 1, specDigest: 'd'.repeat(64) };
  const body = Buffer.from('deterministic transcript row\n'.repeat(470000));

  assert(body.length > 8000000);

  try {
    for (const origin of ['a', 'b']) {
      const dir = join(home, 'native', origin.repeat(64));

      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'session.jsonl'), body);
    }

    await writeFile(join(home, 'ordinary.json'), 'ordinary');
    const receipt = await retainRemoteEvidence(store, 'e'.repeat(64), claim, home);

    assert(receipt.bytes > 24000000);
    const manifest = JSON.parse(objects.get(receipt.key)!);

    for (const file of manifest.files) {
      if (file.path.startsWith('native/')) assert(file.index && !file.chunks);

      const parts = [];

      for await (const key of retainedChunkKeys(store, file)) parts.push(Buffer.from(JSON.parse(objects.get(key)!).base64, 'base64'));
      const actual = Buffer.concat(parts);

      assert.equal(actual.length, file.bytes);
      assert.equal(await remoteDigest({ base64: actual.toString('base64') }), file.digest);

      if (file.path.startsWith('native/')) assert.deepEqual(actual, body);
    }

    const originalObjects = new Map(objects);
    const repeated = await retainRemoteEvidence(store, 'e'.repeat(64), claim, home);

    assert.equal(repeated.digest, receipt.digest); assert.equal(repeated.usage.readbackComplete, true);
    assert.deepEqual(objects, originalObjects, 'Repeated retention does not rewrite immutable content');
    const path = `native/${'a'.repeat(64)}/session.jsonl`;

    assert.deepEqual(await readPrivateFile(home, path, new AbortController().signal, Infinity), body);
    await assert.rejects(readPrivateFile(home, path, new AbortController().signal, 2048000), /oversized/);
    await writeFile(join(home, 'too-large'), Buffer.alloc(8000001));
    assert((await retainRemoteEvidence(store, 'e'.repeat(64), claim, home)).bytes > receipt.bytes);
    await rm(join(home, 'too-large'));
    for (let i = 0; i < 4; i++) await writeFile(join(home, `ordinary-${i}`), Buffer.alloc(6100000));
    assert((await retainRemoteEvidence(store, 'e'.repeat(64), claim, home)).bytes > 24000000);
    for (let i = 0; i < 4; i++) await rm(join(home, `ordinary-${i}`));
    await symlink(join(home, 'ordinary.json'), join(home, 'link'));
    assert.equal((await retainRemoteEvidence(store, 'e'.repeat(64), claim, home)).usage.retentionComplete, false);
    const paged = manifest.files.find((file: any) => file.index);
    const pageKey = `${paged.index.prefix}0.json`, saved = objects.get(pageKey)!;

    objects.set(pageKey, saved.replace('chunks', 'broken'));
    await assert.rejects(async () => { for await (const _ of retainedChunkKeys(store, paged)) {} }, /index/);
  } finally { await rm(home, { recursive: true, force: true }); }
});
