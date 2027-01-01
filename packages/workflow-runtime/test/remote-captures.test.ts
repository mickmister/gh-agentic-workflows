import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, symlink, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { beginCaptures, finishCaptures, verifyRetainedCaptures, validateCapturePng } from '../src/remote-captures.ts';
import { retainRemoteEvidence } from '../src/remote-retention.ts';
import type { RemoteS3Records } from '../src/remote-records.ts';
import type { RemoteRunnerClaim } from '../src/remote-receiver.ts';
import { captureSource, pngFixture, writeCaptureFixtures } from './capture-fixture.ts';

test('candidate/check isolated captures validate, bind exact source and roundtrip through actual private retention', async () => {
  const home = await mkdtemp(join(tmpdir(), 'capture-proof-'));

  try {
    const capture = await beginCaptures(home, captureSource);

    await writeCaptureFixtures(capture.directory);
    const manifest = await finishCaptures(capture);

    assert.deepEqual(manifest.source, captureSource); assert.equal(manifest.files.length, 6);
    const later = await beginCaptures(home, { ...captureSource, candidate: 'c'.repeat(40) });

    assert.notEqual(later.directory, capture.directory); await assert.rejects(finishCaptures(later), /missing/);
    await rm(later.directory, { recursive: true });
    const objects = new Map<string, string>();
    const store = { namespace: async () => 'private/', put: async (key: string, text: string) => { if (objects.has(key)) return null;

        objects.set(key, text);

        return 'v1'; }, get: async (key: string) => objects.has(key) ? { text: objects.get(key)!, version: 'v1' } : null } as unknown as RemoteS3Records;
    const claim = { owner: 'fixture', fence: 1, specDigest: 'd'.repeat(64) } as RemoteRunnerClaim;
    const retained = await retainRemoteEvidence(store, 'e'.repeat(64), claim, home);
    const index = JSON.parse(objects.get(retained.key)!);

    assert.equal(index.files.length, 7); assert.equal(index.specDigest, claim.specDigest);

    for (const file of index.files) {
      const bytes = Buffer.concat(file.chunks.map((key: string) => Buffer.from(JSON.parse(objects.get(key)!).base64, 'base64')));

      assert.deepEqual(bytes, await readFile(join(home, file.path)));

      if (file.path.endsWith('manifest.json')) assert.deepEqual(JSON.parse(bytes.toString()).source, captureSource);
      else assert.equal(createHash('sha256').update(bytes).digest('hex'), manifest.files.find(f => file.path.endsWith(f.path))!.sha256);
    }

    await writeFile(join(capture.directory, 'phone-portrait.png'), Buffer.from('changed'));
    assert.equal((await retainRemoteEvidence(store, 'e'.repeat(64), claim, home)).usage.retentionComplete, false);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('valid controlled raster exceeds former 2MB and 4096 dimension limits with six bound captures', async () => {
  const home = await mkdtemp(join(tmpdir(), 'large-capture-'));

  try {
    const capture = await beginCaptures(home, captureSource);

    await writeCaptureFixtures(capture.directory);
    const png = pngFixture(5000, 120, true);

    assert(png.length > 2000000);
    await writeFile(join(capture.directory, 'phone-portrait.png'), png);
    const manifest = await finishCaptures(capture);

    assert.equal(manifest.files.find(file => file.path === 'phone-portrait.png')!.width, 5000);
    assert.equal((await verifyRetainedCaptures(capture.directory, capture.invocation)).size, 7);
  } finally { await rm(home, { recursive: true, force: true }); }
});
test('capture validation rejects empty/non-media/malformed-large/links/unexpected files and tampered source manifest', async () => {
  const home = await mkdtemp(join(tmpdir(), 'capture-negative-'));

  try {
    for (const kind of ['empty', 'text', 'oversize', 'symlink', 'directory', 'extra', 'source']) {
      const capture = await beginCaptures(home, captureSource);

      await writeCaptureFixtures(capture.directory);
      const target = join(capture.directory, 'phone-portrait.png');

      if (kind === 'empty' || kind === 'text' || kind === 'oversize') await writeFile(target, kind === 'empty' ? Buffer.alloc(0) : kind === 'text' ? Buffer.from('not png') : Buffer.alloc(2_000_001));

      if (kind === 'symlink' || kind === 'directory') { await rm(target);

        if (kind === 'symlink') await symlink('/etc/passwd', target); else await mkdir(target); }

      if (kind === 'extra') await writeFile(join(capture.directory, 'credentials.txt'), 'not collected');

      if (kind === 'source') {
        await finishCaptures(capture); const file = join(capture.directory, 'manifest.json'), data = JSON.parse(await readFile(file, 'utf8'));

        data.invocation = 'another-check'; await writeFile(file, JSON.stringify(data));
        await assert.rejects(verifyRetainedCaptures(capture.directory, capture.invocation), /mismatch/);
      } else await assert.rejects(finishCaptures(capture));

      await rm(capture.directory, { recursive: true });
    }

    const png = pngFixture();

    png[png.length - 1] ^= 1; assert.throws(() => validateCapturePng(png), /CRC/);
    await symlink('/tmp', join(home, 'escape')); await assert.rejects(beginCaptures(join(home, 'escape'), { ...captureSource, candidate: 'invalid' }));
    await rm(join(home, 'source-captures'), { recursive: true });
    await symlink('/tmp', join(home, 'source-captures'));
    await assert.rejects(beginCaptures(home, captureSource), /Unsafe/);
  } finally { await rm(home, { recursive: true, force: true }); }
});
