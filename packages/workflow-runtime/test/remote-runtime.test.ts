import { remoteCli } from '../src/remote-cli.ts';
import { invokeContextual } from '../src/remote-contextual.ts';
import { accountToken, accountConnection } from '../src/remote-account-config.ts';
import { captureSource, writeCaptureFixtures } from './capture-fixture.ts';
// Controlled HTTP/storage effects through production AWS SDK and GitHub adapter.
// No live cloud, model inference, source publication or provider acceptance.
import { stageActionsHome } from '../src/remote-actions.ts';
import { checkFormSource, sourcePnpmArgs, runSourceCommand } from '../src/remote-source-check.ts';
import { execFileSync } from 'node:child_process';
import { publishedWorkspaceContext } from '../src/remote-context.ts';
import { discoverRemoteWorkspace } from '../src/remote-bootstrap.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtemp, mkdir, writeFile, rm, readFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { startRemoteStdio } from '../src/remote-stdio-main.ts';
import { runRemoteBootstrap, remoteReceiverSettings } from '../src/remote-bootstrap.ts';
import { S3Client } from '@aws-sdk/client-s3';
import { invoke, type Invocation } from '../../workflow-tools/src/definitions.ts';
import { githubRemoteHost, type RemoteBinding } from '../../workflow-tools/src/remote-github.ts';
import { remoteServices } from '../../workflow-tools/src/remote-services.ts';
import { remoteDigest, type RemoteRecord } from '../../workflow-tools/src/remote-contract.ts';
import { RemoteS3Records, type RemoteStorage } from '../src/remote-records.ts';
import { claimRemoteRunner, verifyRemoteStart, type ReceivingFacts } from '../src/remote-receiver.ts';

const sha = 'a'.repeat(40), runtime = 'b'.repeat(40);
const config: RemoteStorage = { endpoint: 'https://private.example/', region: 'auto', bucket: 'private', prefix: 'executions/',
  workspace: 'one', actor: 'github:123', installationId: 7, accessKeyId: 'fixture', secretAccessKey: 'fixture' };
const binding: RemoteBinding = { workspace: 'one', appId: 9, installationId: 7, members: ['123'],
  deployment: { repository: 'fixture/deployment', branch: 'accepted', workflow: '.github/workflows/workflow-remote.yml', catalog: 'agent-workflows/remote-catalog.json' },
  runtime: { repository: 'fixture/runtime', commit: runtime, path: 'package.json' },
  sources: [{ member: 'app', repository: 'fixture/source', branch: 'main' }], workflows: ['development'],
  execution: { model: 'fixture', timeoutSeconds: 300, sources: [{ member: 'app', repository: 'fixture/source', branch: 'main', check: ['node', '--test'] }] } };
const facts: ReceivingFacts = { repository: 'fixture/deployment', ref: 'refs/heads/accepted', sha, workflow: 'fixture/deployment/.github/workflows/workflow-remote.yml@refs/heads/accepted', actor: 'fixture-user', actorId: '123', runId: '900', attempt: 1, event: 'workflow_dispatch' };

export function controlledS3() {
  const objects = new Map<string, { text: string; version: string }>();
  let sequence = 0, lost = false, puts = 0;
  const requests: { method: string; key: string; headers: Record<string, string> }[] = [];
  const client = new S3Client({ endpoint: config.endpoint, region: 'auto', forcePathStyle: true, credentials: { accessKeyId: 'fixture', secretAccessKey: 'fixture' },
    maxAttempts: 1, requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
    requestHandler: { async handle(request: { method: string; path: string; query: Record<string, string>; headers: Record<string, string>; body?: string }) {
      const key = decodeURIComponent(request.path.replace('/private/', ''));

      requests.push({ method: request.method, key, headers: request.headers });
      const respond = (statusCode: number, body: string, headers = {}) => ({ response: { statusCode, headers, body: Readable.from([body]) } });

      if (request.method === 'GET' && request.query['list-type']) {
        const keys = [...objects.keys()].filter(item => item.startsWith(request.query.prefix)).sort();
        const start = Number(request.query['continuation-token'] ?? 0), selected = keys.slice(start, start + Number(request.query['max-keys']));
        const more = start + selected.length < keys.length;

        return respond(200, `<ListBucketResult><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${start + selected.length}</NextContinuationToken>` : ''}${selected.map(item => `<Contents><Key>${item}</Key></Contents>`).join('')}</ListBucketResult>`);
      }

      if (request.method === 'GET') {
        const row = objects.get(key);

          return row ? respond(200, row.text, { etag: row.version }) : respond(404, '<Error><Code>NoSuchKey</Code></Error>');
      }

      if (request.method === 'PUT') {
        puts++;
        assert.ok(request.headers['if-match'] || request.headers['if-none-match']);
        const old = objects.get(key);

        if (request.headers['if-none-match'] === '*' ? !!old : old?.version !== request.headers['if-match']) return respond(412, '<Error><Code>PreconditionFailed</Code></Error>');

        const version = `"${++sequence}"`;

          objects.set(key, { text: String(request.body), version });

        if (lost) { lost = false;

            throw Error('Controlled commit then lost ACK'); }

        return respond(200, '', { etag: version });
      }

      throw Error('Unexpected controlled S3 request');
    } } });

  return { client, objects, requests, store: (scope = config) => new RemoteS3Records(client, scope), lose() { lost = true; }, puts: () => puts };
}

function controlledGitHub() {
  let sends = 0, revoked = false, providerTampered = false;

  const fetcher: typeof fetch = async input => {
    const route = (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).slice('https://api.github.com'.length);

    if (route.endsWith('/dispatches')) { sends++;

      return new Response(null, { status: 204 }); }

    if (/^\/repos\/fixture\/[^/]+$/.test(route)) return Response.json({ full_name: route.slice('/repos/'.length), permissions: { push: !revoked } });

    if (route === '/user') return Response.json({ id: 123, login: 'fixture-user' });

    if (route.startsWith('/user/installations?')) return Response.json({ installations: [{ id: 7, app_id: 9, permissions: { actions: revoked ? 'read' : 'write' } }] });

    if (route.startsWith('/user/installations/7/repositories?')) return Response.json({ repositories: ['fixture/deployment', 'fixture/runtime', 'fixture/source'].map(full_name => ({ full_name })) });

    if (route.endsWith('/permission')) return Response.json({ permission: 'write' });

    if (route.includes('/git/ref/')) return Response.json({ object: { sha } });

    if (route.includes('/git/commits/')) return Response.json({ sha: route.split('/').at(-1) });

    if (route.includes('/contents/')) {
      const text = route.includes('remote-catalog.json') ? JSON.stringify({ version: 1, workflows: [{ descriptor: { id: 'development', title: 'Controlled', inputSchema: {}, outputSchema: {}, capabilities: [], effects: 'source-write', qualification: [] }, definition: 'graph.yml', resources: [] }] }) : 'workflow: {id: development}\ninputs: {execution: {type: string}, model: {type: string}}\n';

      return Response.json({ type: 'file', encoding: 'base64', size: Buffer.byteLength(text), content: Buffer.from(text).toString('base64') });
    }

    if (route.includes('/actions/runs/')) return Response.json({ id: 900, run_attempt: 1, repository: { full_name: facts.repository }, head_sha: providerTampered ? runtime : sha,
      head_branch: 'accepted', actor: { id: 123, login: 'fixture-user' }, triggering_actor: { id: 123 }, event: 'workflow_dispatch', path: binding.deployment.workflow, status: 'in_progress' });

    throw Error('Unexpected controlled GitHub route ' + route);
  };

  return { fetcher, sends: () => sends, revoke() { revoked = true; }, tamper() { providerTampered = true; } };
}

async function admit(s: ReturnType<typeof controlledS3>, g: ReturnType<typeof controlledGitHub>, workspace = 'one', key = 'controlled', account = false) {
  const scope = account ? { installationId: undefined, accountScope: 'shared', engagement: 'fixture', workspaceRef: 'ws-' + '1'.repeat(32) } : {};
  const selected = { ...binding, workspace, ...scope };
  const store = s.store({ ...config, workspace, ...scope });
  const host = githubRemoteHost({ async binding() { return selected; }, async token() { return 'ghu_fixture'; }, async thread() { return { id: 'c3b4613c-35b3-461b-b0fa-e4712841d800', causes: [] }; } }, g.fetcher);
  const context: Invocation = { actor: config.actor, callId: 'fixture', signal: AbortSignal.timeout(30000), async authorize() {}, services: remoteServices(store, host).services };
  const receipt = await invoke(context, 'workflow_run', { workspace, key, workflow: 'development', input: { task: 'controlled', repos: ['app'] } });

  return { store, record: (await store.read((receipt as { id: string }).id))!.value };
}

test('typed authoring S3 uses isolated private namespaces and conditional no-retry effects', async () => {
  const s = controlledS3(), id = 'd'.repeat(64);

  try {
    const draft = { version: 1 as const, owner: 'e'.repeat(64), base: sha, workflow: 'reader', files: [{ path: 'agent-workflows/authored/prompt.md', text: 'x'.repeat(300000) }], catalog: '{}', registration: false };

    assert.equal(await s.store().createDraft(id, draft), true);
    assert.equal(await s.store().createDraft(id, draft), false);
    assert.deepEqual(await s.store().readDraft(id), draft);
    assert.equal(await s.store({ ...config, actor: 'github:456' }).readDraft(id), null);
    const effect = { version: 1 as const, owner: draft.owner, draft: id, base: sha, candidate: runtime };

    s.lose(); const before = s.puts();

    await assert.rejects(s.store().createEffect(id, effect), /lost ACK/);
    assert.equal(s.puts(), before + 1);
    assert.deepEqual(await s.store().readEffect(id), effect);
    assert.equal(await s.store().createEffect(id, effect), false);
    assert([...s.objects.keys()].every(key => /\/authoring\/(drafts|effects)\/[a-f0-9]{64}\.json$/.test(key)));
    await assert.rejects(s.store().readDraft('../escape'), /identity/);
    await assert.rejects(s.store().createDraft(id, { ...draft, version: 2 } as never));
  } finally { s.client.destroy(); }
});

test('production S3 conditional adapter: two namespaces, fresh authoritative discovery, lost ACK/readback, stale writes, bounded pages', async () => {
  const s = controlledS3(), g = controlledGitHub();
  const one = await admit(s, g), two = await admit(s, g, 'two');

  assert.notEqual(one.record.id, two.record.id); assert.equal(g.sends(), 2);
  assert.equal((await s.store().page({ workspace: 'one', actor: config.actor })).rows.length, 1);
  await assert.rejects(s.store().page({ workspace: 'two', actor: config.actor }), /scope/);
  const current = (await one.store.read(one.record.id))!;

  s.lose(); const before = s.puts();

  await assert.rejects(one.store.replace(one.record.id, current.version, { ...one.record, receipt: { ...one.record.receipt, state: 'queued' } }), /lost ACK/);
  assert.equal(s.puts(), before + 1);
  assert.equal((await s.store().read(one.record.id))!.value.receipt.state, 'queued');
  assert.equal(await one.store.replace(one.record.id, current.version, one.record), null);
  for (let i = 0; i < 34; i++) await admit(s, g, 'one', `page-${i}`);
  const page = await s.store().page({ workspace: 'one', actor: config.actor });

  assert.equal(page.rows.length, 32); assert.ok(page.cursor);
  assert.equal((await s.store().page({ workspace: 'one', actor: config.actor }, page.cursor)).rows.length, 3);
  await assert.rejects(two.store.page({ workspace: 'two', actor: config.actor }, page.cursor), /Foreign/);
  s.client.destroy();
});
test('dispatch -> production S3 -> receiver actual API facts -> CAS owner; stale starts/grants/provider/tampered digest fail closed', async () => {
  const s = controlledS3(), g = controlledGitHub(), { store, record } = await admit(s, g);
  const verify = (value: RemoteRecord) => verifyRemoteStart(value, facts, binding, 'ghu_fixture', AbortSignal.timeout(30000), g.fetcher);

  await assert.rejects(claimRemoteRunner(store, record.id, 'f'.repeat(64), facts, verify), /digest/);
  g.tamper(); await assert.rejects(verify(record), /provider mismatch/);
  const good = controlledGitHub();
  const currentVerify = (value: RemoteRecord) => verifyRemoteStart(value, facts, binding, 'ghu_fixture', AbortSignal.timeout(30000), good.fetcher);
  const runner = await claimRemoteRunner(store, record.id, record.specDigest, facts, currentVerify);

  await assert.rejects(claimRemoteRunner(store, record.id, record.specDigest, facts, currentVerify), /already claimed/);
  let starts = 0;

  await runner.start(async () => { starts++; });
  await assert.rejects(runner.start(async () => { starts++; }), /consumed/); assert.equal(starts, 1);
  await assert.rejects(runner.retain('completed', { nativeCompletion: false }), /Native independent/);
  good.revoke(); await assert.rejects(runner.active(), /grant denied/);
  const row = (await store.read(record.id))!;

  await assert.rejects(store.replace(record.id, row.version, { ...row.value, receipt: { ...row.value.receipt, provider: { repository: facts.repository, runId: '999', attempt: 1 } } }), /identity is immutable/);
  assert.equal(g.sends(), 1); s.client.destroy();
});
test('lost receiver claim ACK retains provider correlation but never starts from readback', async () => {
  const s = controlledS3(), g = controlledGitHub(), { store, record } = await admit(s, g);

  s.lose(); const before = s.puts();
  const verify = (value: RemoteRecord) => verifyRemoteStart(value, facts, binding, 'ghu_fixture', AbortSignal.timeout(30000), g.fetcher);

  await assert.rejects(claimRemoteRunner(store, record.id, record.specDigest, facts, verify), /lost ACK/);
  assert.equal(s.puts(), before + 1);
  const fresh = await store.read(record.id);

  assert.equal(fresh!.value.receipt.provider?.runId, '900');
  await assert.rejects(claimRemoteRunner(store, record.id, record.specDigest, facts, verify), /already claimed/);
  assert.equal(await remoteDigest(fresh!.value.specification), record.specDigest); s.client.destroy();
});
test('remote stdio private configuration setup fails precisely before any provider effects', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-stdio-setup-')), file = join(root, 'settings.json');

  try {
    await writeFile(file, '{}', { mode: 0o644 });
    await assert.rejects(startRemoteStdio(file, {}), /private mode-0600/);
    const { accessKeyId: _a, secretAccessKey: _s, ...storage } = config;

    await rm(file); await writeFile(file, JSON.stringify({ version: 1, actor: config.actor, binding, storage,
      tokenEnv: 'APP_TOKEN', accessKeyEnv: 'S3_ACCESS', secretKeyEnv: 'S3_SECRET' }), { mode: 0o600 });
    await assert.rejects(startRemoteStdio(file, {}), /Missing remote credential environment variable: APP_TOKEN/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('account receiver authenticates stable scope before CAS/checkout and uses same canonical S3 namespace', async () => {
  const s = controlledS3(), g = controlledGitHub(), { record } = await admit(s, g, 'one', 'account-receiver', true);
  const root = await mkdtemp(join(tmpdir(), 'account-receiver-'));

  try {
    const { workspace: _w, appId: _a, installationId: _i, ...policy } = binding;
    const settings = remoteReceiverSettings.parse({ version: 3, connection: { binding: { ...policy, accountScope: 'shared' }, storage: { prefix: config.prefix }, credential: { kind: 'env', name: 'DEVFRAME_AGENT_TOKEN' } } });
    const env = { REMOTE_WORKSPACE: 'one', REMOTE_ENGAGEMENT: 'fixture', REMOTE_WORKSPACE_REF: record.workspaceRef, GITHUB_REPOSITORY: facts.repository,
      GITHUB_REF: facts.ref, GITHUB_SHA: facts.sha, GITHUB_WORKFLOW_REF: facts.workflow, GITHUB_ACTOR: facts.actor, GITHUB_ACTOR_ID: facts.actorId,
      GITHUB_RUN_ID: facts.runId, GITHUB_RUN_ATTEMPT: '1', GITHUB_EVENT_NAME: facts.event, REMOTE_EXECUTION: record.id, REMOTE_SPECIFICATION_DIGEST: record.specDigest,
      DEVFRAME_AGENT_TOKEN: 'classic-controlled', AWS_ENDPOINT_URL_S3: config.endpoint, AWS_DEFAULT_REGION: config.region, S3_CACHE_BUCKET: config.bucket,
      AWS_ACCESS_KEY_ID: 'fixture', AWS_SECRET_ACCESS_KEY: 'fixture', AWS_SESSION_TOKEN: 'controlled-session' };
    let checkouts = 0;
    const effects = { store(raw: unknown) { return s.store(raw as RemoteStorage); },
      async discover(_target: string, workspace: string) { return { workspace, engagement: 'fixture',
        repositories: [{ path: 'app', branch: 'refs/heads/main', remotes: [{ url: 'https://github.com/fixture/source.git' }] }] }; },
      async checkout() { checkouts++;

        throw Error('Controlled stop after verified account claim'); } };

    await assert.rejects(runRemoteBootstrap(settings, { ...env, REMOTE_ENGAGEMENT: 'foreign' }, root, g.fetcher, effects), /unavailable/);
    assert.equal(checkouts, 0);
    await assert.rejects(runRemoteBootstrap(settings, env, root, g.fetcher, effects), /native completion not established/);
    assert.equal(checkouts, 1);
    assert.ok([...s.objects.keys()].some(key => key.includes('/remote-account-v1/') && key.endsWith(`/records/${record.id}.json`)));
    await assert.rejects(runRemoteBootstrap(settings, env, root, g.fetcher, effects), /already claimed|settled/);
    assert.equal(checkouts, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('published nugs fresh unattached account receiver bridges local ref through immutable manifest witness without duplicate dispatch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'account-published-')), cli = new URL('../../../node_modules/@mickmister/nugs/bin/nugs.js', import.meta.url).pathname;
  const home = join(root, 'home'), attached = join(root, 'attached'), receiver = join(root, 'receiver'), remote = join(root, 'store.git'), configFile = join(root, 'config.json');

  await mkdir(home); await mkdir(attached); await mkdir(receiver);
  const localEnv = { PATH: process.env.PATH, HOME: home };
  const nugs = (cwd: string, ...args: string[]) => JSON.parse(execFileSync(process.execPath, [cli, ...args, '--config', configFile], { cwd, env: localEnv, encoding: 'utf8' }) || 'null');
  const previousHome = process.env.HOME;

  process.env.HOME = home;

  try {
    execFileSync('git', ['init', '--bare', remote], { stdio: 'ignore' });
    nugs(root, 'config', 'workspace-store', '--target', 'fixture', '--engagement', 'fixture', '--remote', remote);
    nugs(root, 'workspace', 'create', '--target', 'fixture', '--workspace', 'one', '--purpose', 'Actual account bridge', '--root', attached);
    nugs(root, 'workspace', 'select', '--target', 'fixture', '--workspace', 'one', '--root', attached);
    const doc = nugs(attached, 'documents', 'read', '--name', 'workspace/manifest.json');
    const manifest = join(root, 'manifest.json');

    await writeFile(manifest, JSON.stringify({ schema_version: 1, workspace: 'one', observed_at: new Date().toISOString(), repositories: [{ path: 'app', branch: 'refs/heads/main', publication: 'unverified', dirty: false, remotes: [{ name: 'origin', url: 'https://github.com/fixture/source.git' }] }] }));
    nugs(attached, 'documents', 'upsert', '--name', 'workspace/manifest.json', '--expected', doc.document.version, '--file', manifest);
    await mkdir(join(home, '.config', 'nugs'), { recursive: true }); await writeFile(join(home, '.config', 'nugs', 'config.json'), await readFile(configFile));
    const local = await publishedWorkspaceContext(attached, localEnv);

    await assert.rejects(publishedWorkspaceContext(receiver, localEnv), /attachment/);
    const discovered = await discoverRemoteWorkspace('', 'one', AbortSignal.timeout(15000), configFile);

    assert.equal('workspaceRef' in discovered, false); assert.equal(discovered.manifestCommit, local.manifestCommit);
    const s = controlledS3(), g = controlledGitHub();
    const scope = { installationId: undefined, accountScope: 'shared', engagement: local.context.engagement, workspaceRef: local.context.workspace_ref };
    const selected = { ...binding, ...scope }, store = s.store({ ...config, ...scope });
    let token = 'classic-fixture';
    const input = { workspace: 'one', key: 'published-bridge', workflow: 'development', input: { task: 'Controlled bridge', repos: ['app'] } };
    const context: Invocation = { actor: config.actor, callId: 'bridge', signal: AbortSignal.timeout(30000), async authorize() {}, services: {} };
    const run = () => invoke({ ...context, services: remoteServices(store, githubRemoteHost({ async binding() { return selected; }, async token() { return token; }, async thread() { return undefined; },
      async workspaceBinding() { return { workspaceRef: local.context.workspace_ref, engagement: local.context.engagement, manifestVersion: local.manifestVersion, manifestCommit: local.manifestCommit }; } }, g.fetcher)).services }, 'workflow_run', input);
    const admitted = await run() as { id: string };

    token = 'rotated-fixture'; assert.deepEqual(await run(), admitted); assert.equal(g.sends(), 1);
    const record = (await store.read(admitted.id))!.value;
    const { workspace: _w, appId: _a, installationId: _i, ...policy } = binding;
    const settings = remoteReceiverSettings.parse({ version: 3, connection: { binding: { ...policy, accountScope: 'shared' }, storage: { prefix: config.prefix }, credential: { kind: 'env', name: 'DEVFRAME_AGENT_TOKEN' } } });
    const env = { REMOTE_NUGS_CONFIG_JSON: await readFile(configFile, 'utf8'), REMOTE_WORKSPACE: 'one', REMOTE_ENGAGEMENT: 'fixture', REMOTE_WORKSPACE_REF: local.context.workspace_ref,
      GITHUB_REPOSITORY: facts.repository, GITHUB_REF: facts.ref, GITHUB_SHA: facts.sha, GITHUB_WORKFLOW_REF: facts.workflow, GITHUB_ACTOR: facts.actor, GITHUB_ACTOR_ID: facts.actorId,
      GITHUB_RUN_ID: facts.runId, GITHUB_RUN_ATTEMPT: '1', GITHUB_EVENT_NAME: facts.event, REMOTE_EXECUTION: record.id, REMOTE_SPECIFICATION_DIGEST: record.specDigest,
      DEVFRAME_AGENT_TOKEN: token, AWS_ENDPOINT_URL_S3: config.endpoint, AWS_DEFAULT_REGION: config.region, S3_CACHE_BUCKET: config.bucket, AWS_ACCESS_KEY_ID: 'fixture', AWS_SECRET_ACCESS_KEY: 'fixture' };
    let reached = 0;
    const effects = { store(raw: unknown) { return s.store(raw as RemoteStorage); }, async discover() { assert.fail('Dispatched account execution must not rediscover mutable workspace'); }, async checkout(repository: string, commit: string) { assert.equal(repository, record.specification.runtime.repository); assert.equal(commit, record.specification.runtime.commit); reached++;

        throw Error('Controlled after claim'); } };

    await assert.rejects(runRemoteBootstrap(settings, { ...env, REMOTE_ENGAGEMENT: 'foreign' }, receiver, g.fetcher, effects), /unavailable/);
    await assert.rejects(runRemoteBootstrap(settings, { ...env, REMOTE_WORKSPACE_REF: 'ws-' + 'f'.repeat(32) }, receiver, g.fetcher, effects), /unavailable/);
    // Unrelated Documents publication + selected repository removal/addition
    // after dispatch must not replace the admitted vector or cancel execution.
    const changed = JSON.parse(await readFile(manifest, 'utf8'));

    changed.repositories = [{ path: 'new-member', publication: 'unverified', dirty: false, branch: 'refs/heads/new', remotes: [{ name: 'origin', url: 'https://github.com/fixture/unselected.git' }] }];
    await writeFile(manifest, JSON.stringify(changed));
    nugs(attached, 'documents', 'upsert', '--name', 'workspace/manifest.json', '--expected', local.manifestVersion, '--file', manifest);
    await writeFile(join(root, 'unrelated.txt'), 'unrelated');
    nugs(attached, 'documents', 'upsert', '--name', 'unrelated.txt', '--file', join(root, 'unrelated.txt'));
    // Receiver never rediscovers mutable Documents; its identity comes from
    // canonical private record + configured scope + provider/current actor.
    assert.equal(reached, 0);
    const badRecord = structuredClone(record);

    badRecord.specification.workspaceBinding!.workspaceRef = 'ws-' + 'e'.repeat(32);
    await assert.rejects(store.replace(record.id, (await store.read(record.id))!.version, badRecord), /Admitted workspace identity mismatch/);
    await assert.rejects(runRemoteBootstrap(settings, env, receiver, g.fetcher, effects), /native completion not established/);
    assert.equal(reached, 1); assert.equal(g.sends(), 1);
    await assert.rejects(runRemoteBootstrap(settings, env, receiver, g.fetcher, effects), /already claimed|settled/); assert.equal(reached, 1);
  } finally { process.env.HOME = previousHome; await rm(root, { recursive: true, force: true }); }
});
test('direct contextual admission uses published attachment, selected credentials, one receipt after roster changes and lost dispatch ACK', async () => {
  const root = await mkdtemp(join(tmpdir(), 'actions-admission-')), home = join(root, 'home'), attached = join(root, 'attached'), remote = join(root, 'store.git'), configFile = join(root, 'nugs.json');
  const cli = new URL('../../../node_modules/@mickmister/nugs/bin/nugs.js', import.meta.url).pathname;
  const previousHome = process.env.HOME;

  await mkdir(home); await mkdir(attached); process.env.HOME = home;
  const nugs = (...args: string[]) => JSON.parse(execFileSync(process.execPath, [cli, ...args, '--config', configFile], { cwd: attached, env: { PATH: process.env.PATH, HOME: home }, encoding: 'utf8' }) || 'null');

  try {
    execFileSync('git', ['init', '--bare', remote], { stdio: 'ignore' });
    nugs('config', 'workspace-store', '--target', 'fixture', '--engagement', 'fixture', '--remote', remote);
    nugs('workspace', 'create', '--target', 'fixture', '--workspace', 'one', '--purpose', 'Actual Actions admission', '--root', attached);
    nugs('workspace', 'select', '--target', 'fixture', '--workspace', 'one', '--root', attached);
    const doc = nugs('documents', 'read', '--name', 'workspace/manifest.json');
    const file = join(root, 'manifest.json');

    await writeFile(file, JSON.stringify({ schema_version: 1, workspace: 'one', observed_at: new Date().toISOString(), repositories: [{ path: 'github-ultimate', branch: 'refs/heads/main', publication: 'unverified', dirty: false, remotes: [{ name: 'origin', url: 'https://github.com/fixture/source.git' }] }, { path: 'unselected', branch: 'refs/heads/main', publication: 'unverified', dirty: false, remotes: [{ name: 'origin', url: 'https://github.com/foreign/unselected.git' }] }] }));
    nugs('documents', 'upsert', '--name', 'workspace/manifest.json', '--expected', doc.document.version, '--file', file);
    await mkdir(join(home, '.config', 'nugs'), { recursive: true }); await writeFile(join(home, '.config', 'nugs', 'config.json'), await readFile(configFile));
    const local = await publishedWorkspaceContext(attached, { PATH: process.env.PATH, HOME: home });
    const s = controlledS3(), g = controlledGitHub(); let sends = 0, uncertain = false;

    const fetcher: typeof fetch = async (url, init) => {
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + env.DEVFRAME_AGENT_TOKEN);

      if ((typeof url === 'string' ? url : url instanceof URL ? url.href : url.url).endsWith('/dispatches')) { sends++;

        if (uncertain) throw Error('Lost dispatch ACK'); }

      const response = await g.fetcher(url, init);

      return response.status === 204 ? response : Response.json(JSON.parse((await response.text()).replaceAll('123', '369155458')));
    };

    const { workspace: _w, appId: _a, installationId: _i, ...policy } = binding;
    const connection = { binding: { ...policy, members: ['369155458'], accountScope: 'shared' }, storage: { prefix: config.prefix }, credential: { kind: 'env', name: 'DEVFRAME_AGENT_TOKEN' } };
    const env = { DEVFRAME_AGENT_TOKEN: 'classic-fixture', AWS_ENDPOINT_URL_S3: config.endpoint, AWS_DEFAULT_REGION: config.region, S3_CACHE_BUCKET: config.bucket, AWS_ACCESS_KEY_ID: 'fixture', AWS_SECRET_ACCESS_KEY: 'fixture' };
    const launch = { workspace: 'one', key: 'form-descriptions-code-blocks-1', workflow: 'development', input: { task: 'Controlled task; no application patch', repos: ['github-ultimate'] } };
    const settings = { version: 2, actor: 'github:369155458', connection };
    const bin = join(root, 'bin');

    await mkdir(bin);
    await writeFile(join(bin, 'gh'), `#!${process.execPath}\nrequire('node:fs').appendFileSync(process.env.HOME+'/gh-args',JSON.stringify(process.argv.slice(2))+'\\n');process.stdout.write(process.env.GH_TOKEN);\n`, { mode: 0o700 });
    const localEnv = () => ({ ...env, GH_TOKEN: env.DEVFRAME_AGENT_TOKEN, PATH: bin + ':' + process.env.PATH, HOME: home });
    const ghSettings = { ...settings, connection: { ...connection, credential: { kind: 'gh-oauth' } } };

    const call = async (input = launch, tool = 'workflow_run') => {
      const inputFile = join(root, 'input.json');

      await writeFile(inputFile, JSON.stringify(input));

      return remoteCli([tool === 'workflow_run' ? 'run' : 'validate', inputFile], { ...localEnv(), DEVFRAME_CONNECTION_JSON: JSON.stringify(ghSettings) }, attached, fetcher, factory);
    };

    const factory = (raw: unknown) => s.store(raw as RemoteStorage);
    const timings: any[] = [], originalError = console.error;
    let first;

    try {
      console.error = (line: string) => { timings.push(JSON.parse(line)); };

      first = await call();
    } finally { console.error = originalError; }

    for (const phase of ['authenticated-discovery', 'github-resolve', 'github-authorize', 's3-persistence', 's3-readback', 'dispatch'])
      assert(timings.some(row => row.admissionPhase === phase && row.ok === true), phase);
    assert(timings.every(row => Object.keys(row).sort().join() === 'admissionPhase,durationMs,ok' && Number.isInteger(row.durationMs) && row.durationMs >= 0));
    assert.doesNotMatch(JSON.stringify(timings), /classic-fixture|Launch witness|github.com|task/);
    env.DEVFRAME_AGENT_TOKEN = 'rotated-fixture'; assert.deepEqual(await call(), first); assert.equal(sends, 1);
    const ghArgs = await readFile(join(home, 'gh-args'), 'utf8');

    assert(ghArgs.trim().split('\n').every(line => line === JSON.stringify(['auth', 'token', '--hostname', 'github.com'])));
    assert.doesNotMatch(ghArgs + JSON.stringify(first) + [...s.objects.values()].map(row => row.text).join(), /classic-fixture|rotated-fixture/);
    // Explicit env selection remains selectable, never silently falls back to gh.
    const parsed = accountConnection.parse(connection);

    assert.equal(await accountToken(parsed, localEnv()), 'rotated-fixture');
    await assert.rejects(accountToken(parsed, { PATH: bin }), /no implicit fallback/);
    await writeFile(join(bin, 'gh'), `#!${process.execPath}\nprocess.stderr.write('secret-should-not-leak');process.stdout.write('secret-should-not-leak');process.exit(1);\n`, { mode: 0o700 });
    await assert.rejects(accountToken(accountConnection.parse(ghSettings.connection), localEnv()), error => { assert.doesNotMatch(String(error), /secret-should-not-leak/);

      return true; });
    // Restore deterministic gh for subsequent same-handle inspections.
    await writeFile(join(bin, 'gh'), `#!${process.execPath}\nprocess.stdout.write(process.env.GH_TOKEN);\n`, { mode: 0o700 });
    assert.deepEqual(await invokeContextual(settings, { ...env, PATH: process.env.PATH, HOME: home }, attached, 'workflow_status', { id: (first as { id: string }).id }, fetcher, factory), first); assert.equal(sends, 1);
    assert.ok(s.requests.filter(r => r.method === 'PUT').every(r => r.headers['if-match'] || r.headers['if-none-match'] === '*'));
    uncertain = true;
    await assert.rejects(call({ ...launch, key: 'uncertain' }), /Lost dispatch ACK/);
    const recovered = await call({ ...launch, key: 'uncertain' }) as { id: string };

    assert.equal((await factory({ ...config, installationId: undefined, actor: settings.actor, accountScope: 'shared', engagement: local.context.engagement, workspaceRef: local.context.workspace_ref }).read(recovered.id))!.value.phase, 'attempted'); assert.equal(sends, 2);
    const changed = JSON.parse(await readFile(file, 'utf8'));

    changed.repositories = [{ path: 'unrelated', publication: 'unverified', dirty: false, branch: 'refs/heads/other', remotes: [{ name: 'origin', url: 'https://github.com/foreign/unselected.git' }] }];
    await writeFile(file, JSON.stringify(changed)); nugs('documents', 'upsert', '--name', 'workspace/manifest.json', '--expected', local.manifestVersion, '--file', file);
    assert.deepEqual(await call(), first); assert.equal(sends, 2);
    await assert.rejects(call({ ...launch, key: 'new-unselected' }), /member denied/);
    const staged = join(root, 'actions-home'); const stagedConfig = await stageActionsHome({ NUGS_STORAGE_URL: 'https://github.com/fixture/storage.git' }, staged, 'fixture');

    assert.deepEqual(JSON.parse(await readFile(stagedConfig, 'utf8')), { workspace_stores: { actions: { remote: 'https://github.com/fixture/storage.git', engagement: 'fixture' } } });
    const helper = new URL('../src/remote-actions.ts', import.meta.url).pathname;
    const credential = execFileSync(process.execPath, ['--experimental-strip-types', helper, 'credential', 'get'], { input: 'protocol=https\nhost=github.com\npath=fixture/storage.git\n\n', env: { PATH: process.env.PATH, DEVFRAME_AGENT_TOKEN: 'controlled-secret', NUGS_STORAGE_URL: 'https://github.com/fixture/storage.git' }, encoding: 'utf8' });

    assert.match(credential, /password=controlled-secret/); assert.doesNotMatch(await readFile(join(staged, '.gitconfig'), 'utf8'), /controlled-secret/);
  } finally { process.env.HOME = previousHome; await rm(root, { recursive: true, force: true }); }
});
test('discovery follows published filter-bound tokens beyond 32 entries and 256KB without exec quotas', async () => {
  let calls = 0;

  const command = async (_executable: string, args: string[], options: any) => {
    assert.equal(options.signal.aborted, false); assert.equal(options.timeout, undefined); assert.equal(options.maxBuffer, undefined);
    assert.equal(args[args.indexOf('--prefix') + 1], 'wanted');
    const page = calls++;

    if (page) assert.equal(args[args.indexOf('--token') + 1], 'opaque-filter-bound-token');

    const item = { target: 'selected', workspace: 'wanted', commit: 'a'.repeat(40), manifest_version: 'b'.repeat(40), manifest: { workspace: 'wanted', repositories: [], diagnostic: 'x'.repeat(300000) } };

    return { stdout: JSON.stringify({ discovery: { workspaces: page ? [item] : Array.from({ length: 100 }, (_, i) => ({ workspace: `wanted-${i}` })), ...(page ? {} : { next_token: 'opaque-filter-bound-token' }) } }), stderr: '', stdoutPath: '', stderrPath: '', code: 0, durationMs: 0 };
  };

  const found = await discoverRemoteWorkspace('selected', 'wanted', new AbortController().signal, undefined, command);

  assert.equal(found.manifestCommit, 'a'.repeat(40)); assert.equal(calls, 2);
});
test('bounded source check prepares frozen workspace once and propagates install/build/test failure without credentials', async () => {
  const root = await mkdtemp(join(tmpdir(), 'form-check-'));

  try {
    for (const file of ['pnpm-lock.yaml', 'tests/form-description-code-blocks.test.ts', 'tests/webapp-storybook/form-description-code-blocks.spec.ts']) { await mkdir(join(root, file, '..'), { recursive: true }); await writeFile(join(root, file), 'fixture'); }

    const calls: string[][] = [];

    await mkdir(join(root, 'invocation'));
    await assert.rejects(checkFormSource(root, join(root, 'invocation'), AbortSignal.timeout(30000), captureSource, async () => {}), /captures missing/);
    const captured = await checkFormSource(root, join(root, 'invocation'), AbortSignal.timeout(30000), captureSource, async (command, args, _cwd, env) => { assert.equal(command, 'pnpm'); assert.equal(env.DEVFRAME_AGENT_TOKEN, undefined); assert.equal(env.AWS_SECRET_ACCESS_KEY, undefined); calls.push(args); await writeCaptureFixtures(env.DEVFRAME_FORM_CAPTURE_DIR); });

    assert.deepEqual(captured.source, captureSource);
    assert.deepEqual(calls[0], [...sourcePnpmArgs, 'install', '--frozen-lockfile', '--ignore-scripts']); assert.ok(calls.some(args => args.includes('webapp:build'))); assert.ok(calls.some(args => args.includes('form-description-code-blocks.spec.ts')));
    for (const fail of ['install', 'webapp:build', 'vitest']) await assert.rejects(checkFormSource(root, join(root, 'invocation'), AbortSignal.timeout(30000), captureSource, async (_cmd, args) => { if (args.includes(fail)) throw Error('Controlled ' + fail + ' failure'); }), /failure/);
    // Real subprocess exit, not a mocked runner exception; no dependency install.
    await assert.rejects(runSourceCommand(process.execPath, ['-e', "console.error('concrete build failed');process.exit(23)"], root,
      { PATH: process.env.PATH, HOME: root, LANG: 'C.UTF-8' }, AbortSignal.timeout(30000)), /Source check failed \(23\).*concrete build failed/s);
    // Exercise the generated nested-pnpm wrapper with an existing harmless CLI.
    await checkFormSource(root, join(root, 'invocation'), AbortSignal.timeout(30000), captureSource, async (_cmd, _args, cwd, env) => {
      await runSourceCommand('pnpm', [...sourcePnpmArgs, '--version'], cwd, env, AbortSignal.timeout(30000));
      await writeCaptureFixtures(env.DEVFRAME_FORM_CAPTURE_DIR);
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('actual workflow inputs and production bootstrap load scoped record before independently pinned checkout/native adapter/evidence retention', async () => {
  const s = controlledS3(), g = controlledGitHub(), { record } = await admit(s, g);
  const root = await mkdtemp(join(tmpdir(), 'remote-bootstrap-contract-'));
  const checkouts: string[] = [];

  try {
    const workflow = parseYaml(await readFile(new URL('../../../.github/workflows/workflow-remote.yml', import.meta.url), 'utf8'));

    assert.deepEqual(Object.keys(workflow.on.workflow_dispatch.inputs).sort(), ['engagement', 'execution', 'specification_digest', 'workspace', 'workspace_ref']);
    assert.equal(workflow.jobs.native.steps.at(-1).env.REMOTE_S3_SESSION_TOKEN, '${{ secrets.REMOTE_S3_SESSION_TOKEN }}');
    assert.equal(workflow.jobs.native.steps.at(-1).env.NUGS_STORAGE_URL, '${{ secrets.NUGS_STORAGE_URL }}');
    for (const [key, secret] of Object.entries({ DEVFRAME_AGENT_TOKEN: 'AGENT_GITHUB_PAT', AWS_ENDPOINT_URL_S3: 'S3_CACHE_URL', AWS_DEFAULT_REGION: 'S3_CACHE_REGION', S3_CACHE_BUCKET: 'S3_CACHE_BUCKET', AWS_ACCESS_KEY_ID: 'S3_CACHE_ACCESS_KEY_ID', AWS_SECRET_ACCESS_KEY: 'S3_CACHE_SECRET_ACCESS_KEY', INFERENCE_API_KEY: 'INFERENCE_API_KEY' })) assert.equal(workflow.jobs.native.steps.at(-1).env[key], '${{ secrets.' + secret + ' }}');
    const baseline = parseYaml(await readFile(new URL('../../../.github/workflows/workflow-remote-baseline.yml', import.meta.url), 'utf8'));

    assert.equal(baseline.permissions.contents, 'read');
    assert.equal(baseline.jobs.baseline['runs-on'], 'ubuntu-24.04');
    assert.equal(baseline.jobs.baseline['runs-on'], workflow.jobs.native['runs-on']);
    assert.equal(baseline.jobs.baseline.steps[2].with['node-version'], '22.23.4');
    assert.equal(baseline.jobs.baseline.steps[2].with['node-version'], workflow.jobs.native.steps[1].with['node-version']);
    assert.equal(baseline.jobs.baseline.steps[0].with['persist-credentials'], false);
    assert.match(baseline.jobs.baseline.steps.at(-3).run, /-ge 12000000000/);
    assert.equal(baseline.jobs.baseline.steps.at(-1).if, 'always()');
    assert.match(baseline.jobs.baseline.steps.at(-1).run, /git status --porcelain --untracked-files=all/);
    const bootstrap = await readFile(new URL('../src/remote-bootstrap.ts', import.meta.url), 'utf8');

    assert.match(bootstrap, /retainedCommand\('pnpm', \[\.\.\.sourcePnpmArgs, 'install', '--frozen-lockfile', '--ignore-scripts'\]/);
    assert.match(bootstrap, /import \{ sourcePnpmArgs \} from '\.\/remote-source-check.ts'/);
    assert.match(bootstrap, /retainedCommand\('uv', \['sync', '--project', 'toolchains\/spec-kit', '--frozen', '--python', '3.12.16', '--no-dev'\]/);
    assert.equal(baseline.jobs.baseline.steps[1].with.ref, 'a70436ca1ded6ccff0f28be7bcd608b9723ce4b9');
    assert.equal(baseline.jobs.baseline.steps[1].with['persist-credentials'], false);
    assert.match(baseline.jobs.baseline.steps.at(-2).run, /env -i[\s\S]*--baseline/);
    assert.doesNotMatch(JSON.stringify(baseline), /AWS_|INFERENCE_|workflow_run|git push/);
    await assert.rejects(readFile(new URL('../../../.github/workflows/workflow-remote-admit.yml', import.meta.url)), /ENOENT/);
    assert.ok(workflow.jobs.native.steps.every((step: any) => !step.run?.includes('printf') && !step.run?.includes('GITHUB_ENV')));
    const env = { REMOTE_WORKSPACE: 'one', GITHUB_REPOSITORY: facts.repository, GITHUB_REF: facts.ref, GITHUB_SHA: facts.sha, GITHUB_WORKFLOW_REF: facts.workflow,
      GITHUB_ACTOR: facts.actor, GITHUB_ACTOR_ID: facts.actorId, GITHUB_RUN_ID: facts.runId, GITHUB_RUN_ATTEMPT: '1', GITHUB_EVENT_NAME: facts.event,
      REMOTE_EXECUTION: record.id, REMOTE_SPECIFICATION_DIGEST: record.specDigest, REMOTE_APP_USER_TOKEN: 'ghu_fixture',
      REMOTE_S3_ACCESS_KEY_ID: 'fixture', REMOTE_S3_SECRET_ACCESS_KEY: 'fixture' };
    const { accessKeyId: _a, secretAccessKey: _s, ...storage } = config;
    const { workspace: _w, ...installationBinding } = binding, { workspace: _sw, ...installationStorage } = storage;
    const settings = remoteReceiverSettings.parse({ version: 2, connection: { binding: installationBinding, storage: installationStorage, discovery: { target: 'approved' } } });

    await assert.rejects(runRemoteBootstrap(settings, { ...env, GITHUB_ACTOR_ID: '999' }, root, g.fetcher, {
      async discover() { assert.fail('Actor scope must be checked before discovery'); },
    }), /actor scope denied/);
    await assert.rejects(runRemoteBootstrap(settings, env, root, g.fetcher, {
      async discover(_target, workspace) { return { workspace, repositories: [{ path: 'app', branch: 'refs/heads/main', remotes: [{ url: 'https://github.com/foreign/source.git' }] }] }; },
    }), /source mapping denied/);
    await assert.rejects(runRemoteBootstrap(settings, env, root, g.fetcher, {
      async discover() { throw Error('Workspace discovery is ambiguous/truncated'); },
    }), /ambiguous\/truncated/);
    const result = await runRemoteBootstrap(settings, env, root, g.fetcher, {
      store(raw) { return s.store(raw as RemoteStorage); },
      async discover(target, workspace) { assert.equal(target, 'approved');

        return { workspace, repositories: [{ path: 'app', branch: 'refs/heads/main', remotes: [{ url: 'https://github.com/fixture/source.git' }] }] }; },
      async checkout(repository, commit, target) {
        const retained = (await s.store().read(record.id))!;

        assert.equal(retained.value.receipt.state, 'running'); // Claim precedes executable checkout.
        checkouts.push(`${repository}@${commit}`); await mkdir(target, { recursive: true }); await writeFile(join(target, 'package.json'), '{}');
      },
      async prepareRuntime() {},
      async loadRuntime() { return { async runRemoteDevelopment(options) {
        assert.equal(options.record.specification.execution?.model, 'fixture');
        assert.match(options.graph, /workflow: \{id: development\}/);
        await assert.rejects(options.resource({} as never, 'outside.md'), /outside admitted/);
        await mkdir(options.home); await writeFile(join(options.home, 'engine-output.json'), '{"fixture":true}');

        return { nativeCompletion: true, independentEvidenceVerified: true, deliveryVerified: true,
          native: { execution: 'fixture', runId: '1234abcd', checkpointDigest: 'c'.repeat(64), independentSessions: ['a', 'b'] } };
      } }; },
    });

    assert.equal(result.receipt.state, 'completed');
    assert.deepEqual(checkouts, [`fixture/runtime@${runtime}`, `fixture/source@${sha}`]);
    assert.ok(result.receipt.result?.evidence);
    assert.ok([...s.objects.keys()].some(key => key.includes('/evidence/') && key.includes('/manifest-')));
    assert.equal(g.sends(), 1);
    // Retention failure after verified native completion must not erase truth.
    const reporting = await admit(s, g, 'reporting');
    const reportingResult = await runRemoteBootstrap(settings, { ...env, REMOTE_WORKSPACE: 'reporting', REMOTE_EXECUTION: reporting.record.id, REMOTE_SPECIFICATION_DIGEST: reporting.record.specDigest }, join(root, 'reporting'), g.fetcher, {
      store(raw) { return s.store(raw as RemoteStorage); },
      async discover(_target, workspace) { return { workspace, repositories: [{ path: 'app', branch: 'refs/heads/main', remotes: [{ url: 'https://github.com/fixture/source.git' }] }] }; },
      async checkout(_repository, _commit, target) { await mkdir(target, { recursive: true }); await writeFile(join(target, 'package.json'), '{}'); },
      async prepareRuntime() {},
      async loadRuntime() { return { async runRemoteDevelopment(options) {
        await mkdir(options.home); await symlink('/unreadable-foreign-evidence', join(options.home, 'unsafe'));

        return { nativeCompletion: true, independentEvidenceVerified: true, deliveryVerified: true } as any;
      } }; },
    });

    assert.equal(reportingResult.receipt.state, 'completed');
    assert.equal(reportingResult.receipt.result?.nativeCompletion, true);
    assert.equal(reportingResult.receipt.result?.deliveryVerified, true);
    assert.equal(reportingResult.receipt.result?.retention, 'unavailable-or-incomplete');
    assert.equal(reportingResult.receipt.result?.evidence, undefined);
    const reportingUsage = reportingResult.receipt.result?.usage as { retentionComplete: boolean; entries: number };

    assert.equal(reportingUsage.retentionComplete, false);
    assert.equal(reportingUsage.entries, 2);
    const second = await admit(s, g, 'two');
    const secondEnv = { ...env, REMOTE_WORKSPACE: 'two', REMOTE_EXECUTION: second.record.id, REMOTE_SPECIFICATION_DIGEST: second.record.specDigest };
    let loaded = false;

    // Fresh namespace is discovered with byte-identical trusted connection settings.
    await assert.rejects(runRemoteBootstrap(settings, secondEnv, join(root, 'second'), g.fetcher, {
      store(raw) { loaded = true;

        return s.store(raw as RemoteStorage); },
      async discover(_target, workspace) { return { workspace, repositories: [{ path: 'app', branch: 'refs/heads/main', remotes: [{ url: 'https://github.com/fixture/source.git' }] }] }; },
      async checkout() { throw Error('fixture stops after second workspace claim'); },
    }), /Remote execution failed/);
    assert.equal(loaded, true); assert.equal((await second.store.read(second.record.id))!.value.receipt.provider?.runId, '900');
    await assert.rejects(runRemoteBootstrap(settings, { ...secondEnv, REMOTE_WORKSPACE: 'foreign' }, root, g.fetcher, {
      async discover() { throw Error('Workspace unavailable/ambiguous in authenticated discovery'); },
    }), /unavailable\/ambiguous/);
    await assert.rejects(runRemoteBootstrap(settings, { ...env, REMOTE_WORKSPACE: 'two' }, root, g.fetcher, {
      store(raw) { return s.store(raw as RemoteStorage); },
      async discover(_target, workspace) { return { workspace, repositories: [{ path: 'app', branch: 'refs/heads/main', remotes: [{ url: 'https://github.com/fixture/source.git' }] }] }; },
    }), /unavailable in approved namespaces/);
  } finally { s.client.destroy(); await rm(root, { recursive: true, force: true }); }
});
