import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, link, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readPrivateFile, readPrivateChunks, canonicalDirectory, validateLocalRoots } from '../src/local-files.ts';
import { sourceNetworkEnvironment } from '../src/local-network.ts';

test('actual private evidence paths deny symlink, hardlink, traversal and overlapping roots', async () => {
  const root = await mkdtemp(join(tmpdir(), 'local-boundary-')), signal = AbortSignal.timeout(5000);

  try {
    await writeFile(join(root, 'result.json'), 'private');
    assert.equal((await readPrivateFile(root, 'result.json', signal, 100)).toString(), 'private');
    await symlink(join(root, 'result.json'), join(root, 'alias'));
    await assert.rejects(readPrivateFile(root, 'alias', signal, 100));
    await link(join(root, 'result.json'), join(root, 'hard'));
    await assert.rejects(readPrivateFile(root, 'hard', signal, 100), /Unsafe/);
    await assert.rejects(readPrivateFile(root, '../result.json', signal, 100), /Invalid/);
    await mkdir(join(root, 'child')); await symlink(join(root, 'child'), join(root, 'alias-directory'));
    await assert.rejects(canonicalDirectory(join(root, 'alias-directory'), signal), /symlink/);
    await assert.rejects(validateLocalRoots({ checkout: root, directory: join(root, 'child'), home: root }, { runtime: 'a'.repeat(40), source: 'b'.repeat(40), remote: 'https://github.com/test/source.git' }, signal), /overlap/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('unlimited transcript reads still reject cancellation and change during read', async () => {
  const root = await mkdtemp(join(tmpdir(), 'transcript-change-'));

  try {
    const file = join(root, 'session.jsonl');

    await writeFile(file, Buffer.alloc(200000));
    const chunks = readPrivateChunks(root, 'session.jsonl', new AbortController().signal, Infinity);

    assert.equal((await chunks.next()).done, false);
    await writeFile(file, 'changed');
    await assert.rejects(async () => { for await (const _ of chunks) {} }, /changed/);
    const canceled = new AbortController();

    canceled.abort(Error('canceled'));
    await assert.rejects(readPrivateFile(root, 'session.jsonl', canceled.signal, Infinity), /canceled/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('explicit source network authority contains no ambient storage/inference/check environment', () => {
  const source = { repository: 'test/source', branch: 'allowed' }, grant = { ...source, tokenVariable: 'SOURCE_TOKEN' };
  const value = sourceNetworkEnvironment(grant, source, { SOURCE_TOKEN: 'private-fixture', AWS_SECRET_ACCESS_KEY: 'never', OPENAI_API_KEY: 'never', PATH: 'ambient' });

  assert.deepEqual(Object.keys(value).sort(), ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_KEY_1', 'GIT_CONFIG_VALUE_0', 'GIT_CONFIG_VALUE_1']);
  assert.equal(value.GIT_CONFIG_KEY_0, 'http.https://github.com/test/source.git.extraHeader');
  assert.throws(() => sourceNetworkEnvironment(grant, { ...source, branch: 'foreign' }, { SOURCE_TOKEN: 'token' }), /grant/);
  assert.throws(() => sourceNetworkEnvironment(grant, source, { GITHUB_TOKEN: 'ambient-not-allowed' }), /required/);
});
