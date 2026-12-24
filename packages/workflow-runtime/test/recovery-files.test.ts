import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, lstat, rm, symlink, chmod, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { checkpointRoots, type Checkpoint } from '../../workflow-tools/src/recovery.ts';
import { captureRecoveryFiles, restoreRecoveryFiles } from '../src/recovery-files.ts';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'recovery-files-'));
  const roots: Record<string, string> = {};

  for (const name of checkpointRoots) { roots[name] = join(root, name); await mkdir(roots[name]); }

  const metadata: Omit<Checkpoint, 'roots' | 'entries'> = { version: 1, execution: 'a'.repeat(64), intentDigest: 'b'.repeat(64),
    owner: randomUUID(), fence: 1, occurrence: 'custom-loop/2/role-19', contextDigest: 'c'.repeat(64),
    session: 'native-id', sessionPath: 'native/session.jsonl', enginePath: 'engine/state.json', environmentDigest: 'd'.repeat(64),
    unresolvedEffects: [], nonRestorable: [] };

  await writeFile(join(roots.native, 'session.jsonl'), '{"type":"session","id":"native-id"}\n');
  await writeFile(join(roots.engine, 'state.json'), '{"status":"failed","completed":["first"]}');

  return { root, roots, metadata, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test('fresh OS process restores exact dirty/untracked/binary/mode state, session and deletions as one generation', async () => {
  const f = await fixture();

  try {
    const git = (...args: string[]) => promisify(execFile)('git', ['-C', f.roots.workspace, ...args]);

    await git('init', '--quiet');
    await writeFile(join(f.roots.workspace, 'tracked'), 'base');
    await writeFile(join(f.roots.workspace, 'deleted'), 'base');
    await git('add', '.');
    await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'base');
    await writeFile(join(f.roots.workspace, 'tracked'), 'dirty');
    await rm(join(f.roots.workspace, 'deleted'));
    await mkdir(join(f.roots.workspace, 'empty'));
    await writeFile(join(f.roots.workspace, 'untracked'), Buffer.from([0, 255, 128, 10]));
    await writeFile(join(f.roots.workspace, 'executable'), '#!/bin/sh\nexit 0\n');
    await chmod(join(f.roots.workspace, 'executable'), 0o755);
    await writeFile(join(f.roots.native, 'inference-retry-state.json'), '{"deadline":5000,"retries":3}');
    await writeFile(join(f.roots.results, 'sealed.json'), '{"verdict":"REJECT"}');
    await writeFile(join(f.roots.effects, 'intent.json'), '{"state":"acknowledged"}');
    const value = await captureRecoveryFiles(f.roots, f.metadata);
    const bundle = join(f.root, 'bundle.json');

    await writeFile(bundle, JSON.stringify(value));
    // Restore runs outside the capturing process, using only the retained bundle.
    const destination = join(f.root, 'fresh');
    const module = new URL('../src/recovery-files.ts', import.meta.url).href;
    const script = `import{readFile}from'node:fs/promises';import{restoreRecoveryFiles}from${JSON.stringify(module)};await restoreRecoveryFiles(JSON.parse(await readFile(process.argv[1],'utf8')),process.argv[2]);`;

    await promisify(execFile)(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', script, bundle, destination]);
    const generation = join(destination, 'generation');

    assert.equal(await readFile(join(generation, 'workspace/tracked'), 'utf8'), 'dirty');
    assert.deepEqual(await readFile(join(generation, 'workspace/untracked')), Buffer.from([0, 255, 128, 10]));
    assert.equal((await lstat(join(generation, 'workspace/executable'))).mode & 0o777, 0o755);
    assert.deepEqual(await readdir(join(generation, 'workspace/empty')), []);
    await assert.rejects(lstat(join(generation, 'workspace/deleted')), { code: 'ENOENT' });
    await assert.rejects(lstat(join(generation, 'workspace/.git')), { code: 'ENOENT' });

    for (const name of ['native/session.jsonl', 'native/inference-retry-state.json', 'engine/state.json', 'results/sealed.json', 'effects/intent.json']) {
      assert.deepEqual(await readFile(join(generation, name)), await readFile(join(f.root, name)));
    }

    await assert.rejects(restoreRecoveryFiles(value, destination), { code: 'EEXIST' });
  } finally { await f.cleanup(); }
});

test('unsupported symlinks, special roots, oversize files and unsafe restore parents fail closed', async () => {
  const f = await fixture();

  try {
    await symlink('/etc/passwd', join(f.roots.workspace, 'escape'));
    await assert.rejects(captureRecoveryFiles(f.roots, f.metadata), /unsupported/);
    await rm(join(f.roots.workspace, 'escape'));
    await writeFile(join(f.roots.workspace, 'large'), Buffer.alloc(16_000_001));
    await assert.rejects(captureRecoveryFiles(f.roots, f.metadata), /bytes exceed/);
    await rm(join(f.roots.workspace, 'large'));
    await chmod(f.roots.workspace, 0o1700);
    await assert.rejects(captureRecoveryFiles(f.roots, f.metadata), /Special checkpoint mode/);
    await chmod(f.roots.workspace, 0o700);
    const value = await captureRecoveryFiles(f.roots, f.metadata);

    await symlink(f.root, join(f.root, 'alias'));
    await assert.rejects(restoreRecoveryFiles(value, join(f.root, 'alias/restore')), /parent must be real/);
    await assert.rejects(captureRecoveryFiles({ ...f.roots, workspace: join(f.root, 'alias/workspace') }, f.metadata), /real checkpoint root/);
    const bad = structuredClone(value);

    bad.entries[0].path = '../escape';
    await assert.rejects(restoreRecoveryFiles(bad, join(f.root, 'invalid')), /Unsafe/);
    await assert.rejects(lstat(join(f.root, 'invalid')), { code: 'ENOENT' });
  } finally { await f.cleanup(); }
});
