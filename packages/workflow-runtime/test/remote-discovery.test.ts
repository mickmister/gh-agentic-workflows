// Actual published nugs + private local Git store; no live provider effects.
import { test } from 'node:test';
import { Client } from '../../workflow-tools/node_modules/@modelcontextprotocol/client/dist/index.mjs';
import { StdioClientTransport } from '../../workflow-tools/node_modules/@modelcontextprotocol/client/dist/stdio.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, lstat, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { discoverRemoteWorkspace, remoteReceiverSettings, runRemoteBootstrap } from '../src/remote-bootstrap.ts';
import { contextualWorkspace, publishedWorkspaceContext } from '../src/remote-context.ts';
import { stageNugsConfig } from '../src/remote-nugs-config.ts';
import { bindDiscoveredWorkspace, githubManifestRepository } from '../src/remote-workspace.ts';

const binding = { appId: 9, installationId: 7, members: ['123'], deployment: { repository: 'fixture/deployment', branch: 'main', workflow: '.github/workflows/workflow-remote.yml', catalog: 'catalog.json' },
  runtime: { repository: 'fixture/runtime', commit: 'a'.repeat(40), path: 'package.json' }, workflows: ['development'],
  sources: [{ member: 'app', repository: 'fixture/app', branch: 'feature/app' }, { member: 'app', repository: 'fixture/lib', branch: 'release/lib' }],
  execution: { model: 'fixture', timeoutSeconds: 60, sources: [{ member: 'app', repository: 'fixture/app', branch: 'feature/app', check: ['node', '--test'] }, { member: 'app', repository: 'fixture/lib', branch: 'release/lib', check: ['node', '--test'] }] } };
const storage = { endpoint: 'https://private.example', region: 'auto', bucket: 'private', prefix: 'records/', actor: 'github:123', installationId: 7 };

test('installation grants are alternatives, not per-workspace member registration', () => {
  const settings = { version: 2, connection: { binding, storage, discovery: { target: 'approved' } } };

  assert.equal(remoteReceiverSettings.parse(settings).version, 2);
  assert.throws(() => remoteReceiverSettings.parse({ ...settings, connection: { ...settings.connection, binding: { ...binding, workspace: 'untrusted' } } }));
});
test('manifest remote identity parser never enables alternate transports; TS staging is bounded and private', async () => {
  for (const remote of ['https://github.com/fixture/app.git', 'git@github.com:fixture/app.git', 'ssh://git@github.com/fixture/app.git']) assert.equal(githubManifestRepository(remote), 'fixture/app');
  for (const remote of ['file:///tmp/private', 'https://evil.example/fixture/app', 'https://user:secret@github.com/fixture/app', 'git@github.com:fixture/app.git/extra']) assert.throws(() => githubManifestRepository(remote));
  await assert.rejects(stageNugsConfig({ REMOTE_NUGS_CONFIG_JSON: '{' }, '/unused'), /Invalid/);
  await assert.rejects(stageNugsConfig({ REMOTE_NUGS_CONFIG_JSON: 'x'.repeat(256001) }, '/unused'), /bound/);
  await assert.rejects(stageNugsConfig({ REMOTE_NUGS_CONFIG_JSON: '{}', REMOTE_NUGS_CONFIG_FILE: '/secret' }, '/unused'), /Ambiguous/);
});
test('clean Actions TS staging + published nugs discovers different repository/branch subsets under unchanged connection', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-nugs-discovery-'));
  const cli = new URL('../../../node_modules/@mickmister/nugs/bin/nugs.js', import.meta.url).pathname;
  const remote = join(root, 'store.git'), config = join(root, 'config.json'), home = join(root, 'home');

  await mkdir(home); await mkdir(remote);
  const env = { PATH: process.env.PATH, HOME: home };
  const nugs = (...args: string[]) => execFileSync(process.execPath, [cli, ...args, '--config', config], { env, cwd: root, encoding: 'utf8' });

  try {
    execFileSync('git', ['init', '--bare', remote], { stdio: 'ignore' });
    nugs('config', 'workspace-store', '--target', 'approved', '--engagement', 'fixture', '--remote', remote);

    for (const workspace of ['one', 'two']) {
      const directory = join(root, workspace), member = join(directory, 'app');

      await mkdir(member, { recursive: true }); await writeFile(join(member, 'README'), workspace);
      const git = (...args: string[]) => execFileSync('git', ['-C', member, ...args], { env, stdio: 'pipe' });

      git('init', '-b', workspace === 'one' ? 'feature/app' : 'release/lib'); git('add', '.'); git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '-qm', 'fixture');
      git('remote', 'add', 'origin', workspace === 'one' ? 'git@github.com:fixture/app.git' : 'https://github.com/fixture/lib.git');
      nugs('workspace', 'create', '--target', 'approved', '--workspace', workspace, '--purpose', 'Controlled discovery', '--root', directory);
      nugs('workspace', 'select', '--target', 'approved', '--workspace', workspace, '--root', directory);
      const current = JSON.parse(execFileSync(process.execPath, [cli, 'documents', 'read', '--name', 'workspace/manifest.json', '--config', config], { env, cwd: directory, encoding: 'utf8' }));

      assert.ok(current.document.version);
      const manifestFile = join(root, workspace + '-manifest.json');
      const manifestText = JSON.stringify({ schema_version: 1, workspace, observed_at: new Date().toISOString(), fixture_note: workspace === 'one' ? 'controlled large manifest metadata '.repeat(10000) : '', repositories: [{ path: 'app', publication: 'unverified', dirty: false,
        branch: execFileSync('git', ['-C', member, 'symbolic-ref', 'HEAD'], { env, encoding: 'utf8' }).trim(),
        remotes: [{ name: 'origin', url: execFileSync('git', ['-C', member, 'remote', 'get-url', 'origin'], { env, encoding: 'utf8' }).trim() }] }] });

      if (workspace === 'one') assert(Buffer.byteLength(manifestText) > 300000);

      await writeFile(manifestFile, manifestText);

      try { execFileSync(process.execPath, [cli, 'documents', 'upsert', '--name', 'workspace/manifest.json', '--expected', current.document.version, '--file', manifestFile, '--config', config], { env, cwd: directory }); }
      catch (error: any) { throw Error(error.stdout?.toString() ?? 'Fixture manifest publication failed'); }
    }

    await mkdir(join(home, '.config', 'nugs'), { recursive: true });
    await writeFile(join(home, '.config', 'nugs', 'config.json'), await readFile(config));
    const contexts = [];

    for (const workspace of ['one', 'two']) {
      const attached = await contextualWorkspace(join(root, workspace), env);

      contexts.push(attached);
      assert.equal(attached.context.workspace, workspace); assert.equal(attached.context.engagement, 'fixture');
      assert.ok(attached.context.workspace_ref.startsWith('ws-')); assert.equal(attached.manifest.repositories[0].path, 'app');
      assert.equal((await attached.current()).context.workspace, workspace);

      if (workspace === 'one') {
        const note = (attached.manifest as typeof attached.manifest & { fixture_note: string }).fixture_note;

        assert.equal(note, 'controlled large manifest metadata '.repeat(10000));
        const canceled = new AbortController();

        canceled.abort(Error('Caller canceled workspace refresh'));
        await assert.rejects(attached.current(canceled.signal), /Caller canceled workspace refresh/);
        await assert.rejects(publishedWorkspaceContext(join(root, workspace), env, canceled.signal), /Caller canceled workspace refresh/);
      }
    }

    // Actual production contextual entry, actual SDK transport, no provider calls:
    // tool listing proves startup/context/config composition without a fake host.
    const { appId: _a, installationId: _i, ...accountBinding } = binding;
    const shared = JSON.stringify({ version: 2, actor: 'github:123', connection: { binding: { ...accountBinding, accountScope: 'shared' }, storage: { prefix: 'records/' }, credential: { kind: 'env', name: 'DEVFRAME_AGENT_TOKEN' } } });

    for (const workspace of ['one', 'two']) {
      const client = new Client({ name: 'contextual-fixture', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
      const transport = new StdioClientTransport({ command: process.execPath, args: ['--experimental-strip-types', new URL('../src/remote-stdio-main.ts', import.meta.url).pathname, '--account-env'],
        cwd: join(root, workspace), env: { ...env, PATH: env.PATH ?? '', DEVFRAME_CONNECTION_JSON: shared, DEVFRAME_AGENT_TOKEN: 'classic-controlled', AWS_ENDPOINT_URL_S3: 'https://private.invalid', AWS_DEFAULT_REGION: 'auto', S3_CACHE_BUCKET: 'private', AWS_ACCESS_KEY_ID: 'fixture', AWS_SECRET_ACCESS_KEY: 'fixture' }, stderr: 'pipe' });

      try {
        await client.connect(transport);
        assert.deepEqual((await client.listTools()).tools.map((tool: { name: string }) => tool.name).sort(), [
          'workflow_list', 'workflow_describe', 'workflow_validate', 'workflow_run', 'workflow_status',
          'workflow_evidence', 'workflow_read', 'workflow_write', 'workflow_publish',
        ].sort());
      } finally { await client.close(); }
    }

    assert.notEqual(contexts[0].context.workspace_ref, contexts[1].context.workspace_ref);
    await assert.rejects(publishedWorkspaceContext(root, env), /attachment/);
    // Controlled corruption is confined to this fixture's private HOME; resolver
    // itself is the actual published binary, not a substituted context function.
    const registryFile = join(home, '.config', 'nugs', 'registry.json');
    const originalRegistry = await readFile(registryFile, 'utf8'), registry = JSON.parse(originalRegistry);

    registry.attachments.push({ root: join(root, 'one', 'app'), workspace_ref: contexts[1].context.workspace_ref });
    await writeFile(registryFile, JSON.stringify(registry));
    await assert.rejects(publishedWorkspaceContext(join(root, 'one', 'app'), env), /attachment/);
    registry.attachments.pop(); registry.attachments.find((a: any) => a.root === join(root, 'one')).workspace_ref = contexts[1].context.workspace_ref;
    await writeFile(registryFile, JSON.stringify(registry));
    await assert.rejects(contexts[0].current(), /changed/);
    await writeFile(registryFile, originalRegistry);
    const settings = remoteReceiverSettings.parse({ version: 2, connection: { binding, storage, discovery: { target: 'approved' } } });

    if (settings.version !== 2) throw Error('fixture');

    const raw = await readFile(config, 'utf8');
    const oldHome = process.env.HOME;

    process.env.HOME = home;

    try {
      for (const workspace of ['one', 'two']) {
        const invocation = join(root, 'fresh-' + workspace);
        const staged = await stageNugsConfig({ REMOTE_NUGS_CONFIG_JSON: raw }, invocation);

        assert.equal((await lstat(staged!)).mode & 0o777, 0o600); assert.equal(await readFile(staged!, 'utf8'), raw);
        const manifest = await discoverRemoteWorkspace('approved', workspace, AbortSignal.timeout(15000), staged);

        assert.ok(Array.isArray(manifest.repositories), JSON.stringify(manifest));
        const active = bindDiscoveredWorkspace(settings.connection.binding, workspace, manifest);

        assert.equal(active.sources.length, 1); assert.equal(active.sources[0].member, 'app');
        assert.equal(active.sources[0].repository, workspace === 'one' ? 'fixture/app' : 'fixture/lib');
        assert.equal(active.sources[0].branch, workspace === 'one' ? 'feature/app' : 'release/lib');
        let reached = false;
        const receiving = { REMOTE_NUGS_CONFIG_JSON: raw, REMOTE_WORKSPACE: workspace, GITHUB_REPOSITORY: 'fixture/deployment', GITHUB_REF: 'refs/heads/main', GITHUB_SHA: 'a'.repeat(40),
          GITHUB_WORKFLOW_REF: 'fixture/deployment/.github/workflows/workflow-remote.yml@refs/heads/main', GITHUB_ACTOR: 'fixture', GITHUB_ACTOR_ID: '123', GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '1', GITHUB_EVENT_NAME: 'workflow_dispatch',
          REMOTE_EXECUTION: 'a'.repeat(64), REMOTE_SPECIFICATION_DIGEST: 'b'.repeat(64), REMOTE_APP_USER_TOKEN: 'ghu_fixture', REMOTE_S3_ACCESS_KEY_ID: 'fixture', REMOTE_S3_SECRET_ACCESS_KEY: 'fixture' };

        await assert.rejects(runRemoteBootstrap(settings, receiving, invocation, fetch, {
          store(config: any) { reached = true; assert.equal(config.workspace, workspace);

            throw Error('Controlled stop before S3/provider effects'); },
        }), /Controlled stop/);
        assert.equal(reached, true);
        const changed = structuredClone(manifest);

        changed.repositories[0].branch = 'refs/heads/unauthorized';
        assert.throws(() => bindDiscoveredWorkspace(settings.connection.binding, workspace, changed), /mapping denied/);
        changed.repositories[0].branch = manifest.repositories[0].branch; changed.repositories[0].remotes.push({ url: 'https://github.com/fixture/foreign.git' });
        assert.throws(() => bindDiscoveredWorkspace(settings.connection.binding, workspace, changed), /Ambiguous/);
        const foreign = structuredClone(manifest);

        foreign.repositories[0].remotes = [{ url: 'https://github.com/foreign/source.git' }];
        assert.throws(() => bindDiscoveredWorkspace(settings.connection.binding, workspace, foreign), /mapping denied/);
        const revoked = structuredClone(settings.connection.binding);

        revoked.sources = revoked.sources.filter(source => source.repository !== active.sources[0].repository);
        assert.throws(() => bindDiscoveredWorkspace(revoked, workspace, manifest), /mapping denied/);
        const noCheck = structuredClone(settings.connection.binding);

        noCheck.execution!.sources = [];
        assert.throws(() => bindDiscoveredWorkspace(noCheck, workspace, manifest), /check\/publication grants denied/);
      }

      await assert.rejects(discoverRemoteWorkspace('approved', 'foreign', AbortSignal.timeout(15000), config), /unavailable\/ambiguous/);
    } finally { process.env.HOME = oldHome; }
  } finally { await rm(root, { recursive: true, force: true }); }
});
