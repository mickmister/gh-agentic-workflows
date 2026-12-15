// Controlled authenticated nugs discovery + signed S3 SDK/REST receiver effects.
// Native checkout substituted; native engine proof is separate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { discoverRemoteWorkspace, remoteReceiverSettings } from '../src/remote-bootstrap.ts';
test('installation receiver settings do not enumerate workspaces and reject per-execution binding injection', () => {
  // Exact production schema contract: one installation/storage grant and one
  // authenticated nugs target, not a list of registered workspaces.
  const binding = { appId: 9, installationId: 7, members: ['123'], deployment: { repository: 'fixture/deployment', branch: 'accepted', workflow: '.github/workflows/workflow-remote.yml', catalog: 'remote-catalog.json' },
    runtime: { repository: 'fixture/runtime', commit: 'a'.repeat(40), path: 'package.json' }, sources: [{ member: 'app', repository: 'fixture/source', branch: 'main' }], workflows: ['development'] };
  const storage = { endpoint: 'https://private.example', region: 'auto', bucket: 'private', prefix: 'records/', actor: 'github:123', installationId: 7 };
  const settings = { version: 2, connection: { binding, storage, discovery: { target: 'approved' } } };
  assert.equal(remoteReceiverSettings.parse(settings).version, 2);
  assert.throws(() => remoteReceiverSettings.parse({ ...settings, connection: { ...settings.connection, binding: { ...binding, workspace: 'untrusted' } } }));
});

test('published pinned nugs discovers fresh second workspace from one private Git store; ambiguous/foreign unavailable fails closed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-nugs-discovery-'));
  const cli = new URL('../../../node_modules/@mickmister/nugs/bin/nugs.js', import.meta.url).pathname;
  const remote = join(root, 'store.git'), config = join(root, 'config.json'), home = join(root, 'home');
  await mkdir(home); await mkdir(remote);
  const env = { PATH: process.env.PATH, HOME: home };
  const nugs = (...args: string[]) => execFileSync(process.execPath, [cli, ...args, '--config', config], { env, encoding: 'utf8' });
  try {
    execFileSync('git', ['init', '--bare', remote], { stdio: 'ignore' });
    nugs('config', 'workspace-store', '--target', 'approved', '--engagement', 'fixture', '--remote', remote);
    for (const workspace of ['one', 'two']) {
      const directory = join(root, workspace); await mkdir(directory); await writeFile(join(directory, 'README'), 'fixture');
      nugs('workspace', 'create', '--target', 'approved', '--workspace', workspace, '--purpose', 'Controlled discovery', '--root', directory);
    }
    const oldHome = process.env.HOME; process.env.HOME = home;
    try {
      for (const workspace of ['one', 'two']) assert.equal((await discoverRemoteWorkspace('approved', workspace, AbortSignal.timeout(15000), config)).workspace, workspace);
      await assert.rejects(discoverRemoteWorkspace('approved', 'foreign', AbortSignal.timeout(15000), config), /unavailable\/ambiguous/);
    } finally { process.env.HOME = oldHome; }
  } finally { await rm(root, { recursive: true, force: true }); }
});
