// Production REST adapter with explicitly controlled fixture effects, no live API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bindDiscoveredWorkspace, installationBinding } from '../../workflow-runtime/src/remote-workspace.ts';
import { managedRemoteCatalog } from '../src/remote-github.ts';
import { githubRemoteHost, type RemoteBinding } from '../src/remote-github.ts';
import { remoteDigest, type RemoteRecord } from '../src/remote-contract.ts';
import { invoke, type Invocation } from '../src/definitions.ts';
import { remoteServices, type RemoteRecords } from '../src/remote-services.ts';
import { validateRemoteRecord, type RemoteVersioned } from '../src/remote-contract.ts';

const sha = 'a'.repeat(40), runtime = 'b'.repeat(40);
const binding: RemoteBinding = { workspace: 'one', appId: 9, installationId: 7, members: ['123'],
  deployment: { repository: 'fixture/deployment', branch: 'accepted', workflow: '.github/workflows/remote.yml', catalog: 'agent-workflows/remote-catalog.json' },
  runtime: { repository: 'fixture/runtime', commit: runtime, path: 'package.json' },
  sources: [{ member: 'app', repository: 'fixture/source', branch: 'main' }], workflows: ['development'] };
const context: Invocation = { actor: 'github:123', callId: 'fixture', signal: new AbortController().signal, async authorize() {}, services: {} };

test('discovered authorized workspace binds 65 members and catalog accepts 65 workflows', () => {
  const sources = Array.from({ length: 65 }, (_, i) => ({ member: `member-${i}`, repository: `fixture/repo-${i}`, branch: 'main' }));
  const { workspace: _workspace, ...installation } = binding;
  const grants = installationBinding.parse({ ...installation, sources });
  const bound = bindDiscoveredWorkspace(grants, 'large', { workspace: 'large', repositories: sources.map(source => ({ path: source.member, branch: 'refs/heads/main', remotes: [{ url: `https://github.com/${source.repository}.git` }] })) });

  assert.equal(bound.sources.length, 65);
  const catalog = managedRemoteCatalog.parse({ version: 1, workflows: sources.map((_, i) => ({ descriptor: { id: `workflow-${i}`, title: 'Controlled catalog', interfaceEncoding: 'spec-kit-native', inputSchema: {}, outputSchema: {}, capabilities: [], effects: 'read', qualification: [] }, definition: `workflows/item-${i}.yml`, resources: [] })) });

  assert.equal(catalog.workflows.length, 65);
});

function fixture(account = false) {
  const selected = account ? { ...binding, appId: undefined, installationId: undefined, accountScope: 'shared', engagement: 'attached-engagement', workspaceRef: 'ws-' + '1'.repeat(32) } : structuredClone(binding);
  let token = account ? 'classic-controlled-fixture' : 'ghu_fixture';
  const requests: { url: string; init?: RequestInit }[] = [];
  let moved = false, role = 'write', action = 'write', tampered = false, denied = ''; let bindings = 0;

  const fetcher: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

    requests.push({ url, init });
    assert.ok(url.startsWith('https://api.github.com/'));
    assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${token}`);
    assert.equal(init?.redirect, 'error');
    let result: unknown;
    const route = url.slice('https://api.github.com'.length);

    if (denied && route.startsWith(`/repos/${denied}`)) return Response.json({ message: 'denied' }, { status: 403 });

    if (/^\/repos\/fixture\/[^/]+$/.test(route)) result = { full_name: route.slice('/repos/'.length), permissions: { push: role === 'write' } };
    else if (route === '/user') result = { id: 123, login: 'fixture-user' };
    else if (route === '/user/installations?per_page=100') result = { installations: [{ id: 7, app_id: 9, permissions: { actions: action } }] };
    else if (route.startsWith('/user/installations/7/repositories?')) result = { repositories: ['fixture/deployment', 'fixture/runtime', 'fixture/source'].map(full_name => ({ full_name })) };
    else if (route.endsWith('/permission')) result = { permission: role };
    else if (route.includes('/git/ref/heads/')) result = { object: { sha: moved && route.includes('deployment') ? 'c'.repeat(40) : sha } };
    else if (route.includes('/git/commits/')) result = { sha: route.split('/').at(-1) };
    else if (route.includes('/contents/')) {
      const content = route.includes('remote-catalog.json') ? JSON.stringify({ version: 1, workflows: [{
        descriptor: { id: 'development', title: 'Fixture managed development', interfaceEncoding: 'spec-kit-native', inputSchema: {}, outputSchema: {}, capabilities: [], effects: 'source-write', qualification: ['controlled adapter fixture'] },
        definition: tampered ? '../outside.yml' : 'agent-workflows/development.yml', resources: ['agent-workflows/prompt.md'],
      }] }) : 'workflow: {id: development}\ninputs: {execution: {type: string}, model: {type: string}}\n';

      result = { type: 'file', encoding: 'base64', size: new TextEncoder().encode(content).length, content: btoa(content) };
    } else if (init?.method === 'POST' && route.endsWith('/dispatches')) return new Response(null, { status: 204 });
    else throw Error('Unexpected fixture route ' + route);

    return Response.json(result);
  };

  const host = () => githubRemoteHost({ async binding() { bindings++;

      return selected; }, async token() { return token; }, async thread() { return undefined; } }, fetcher);

  return { host, requests, bindingCalls: () => bindings, deny(repo: string) { denied = repo; }, addUnselected() { selected.sources.push({ member: 'unselected', repository: 'fixture/unselected', branch: 'main' }); }, rotate() { token = 'rotated-account-fixture'; }, move() { moved = true; }, revoke() { role = 'read'; }, readOnly() { action = 'read'; }, tamper() { tampered = true; } };
}

test('production adapter authenticates App user, resolves separate deployment/runtime/closure/source and sends exact correlation once', async () => {
  const f = fixture(), host = f.host(), p = await host.principal(context);
  const spec = await host.resolve({ workspace: 'one', key: 'request', workflow: 'development', input: { task: 'controlled', repos: ['app'] } }, p);

  assert.equal(spec.deployment.commit, sha); assert.equal(spec.runtime.commit, runtime);
  assert.equal(spec.resources.length, 2);
  await host.authorize(spec, p);
  const record: RemoteRecord = { version: 1, id: 'd'.repeat(64), actor: p.actor, installationId: 7, phase: 'attempted',
    specDigest: await remoteDigest(spec), specification: spec, receipt: { id: 'd'.repeat(64), workspace: 'one', state: 'dispatching', resolved: spec.resolved } };

  await host.dispatch(record, p);
  const sends = f.requests.filter(item => item.init?.method === 'POST');

  assert.equal(sends.length, 1);
  assert.equal(sends[0].url, 'https://api.github.com/repos/fixture/deployment/actions/workflows/remote.yml/dispatches');
  assert.equal(typeof sends[0].init?.body, 'string');
  assert.deepEqual(JSON.parse(sends[0].init?.body as string), { ref: 'accepted', inputs: { execution: record.id, specification_digest: record.specDigest, workspace: record.specification.intent.workspace } });
  f.move();
  await assert.rejects(host.dispatch(record, p), /moved/);
  assert.equal(f.requests.filter(item => item.init?.method === 'POST').length, 1);
  await assert.rejects(host.principal(context), /per invocation/);
});

test('connected canonical run uses production REST adapter and immutable remote admission, with labelled fixture storage/effects', async () => {
  const f = fixture(), rows = new Map<string, RemoteVersioned>();
  let serial = 0;
  const records: RemoteRecords = {
    async read(id) { return structuredClone(rows.get(id) ?? null); },
    async replace(id, expected, value) {
      if ((rows.get(id)?.version ?? null) !== expected) return null;

      const row = { version: String(++serial), value: await validateRemoteRecord(structuredClone(value)) };

      rows.set(id, row);

      return structuredClone(row);
    },
    async page() { return { rows: structuredClone([...rows.values()]) }; },
  };
  const input = { workspace: 'one', key: 'connected', workflow: 'development', input: { task: 'Controlled production adapter witness', repos: ['app'] } };

  const call = async () => {
    const remote = remoteServices(records, f.host());

    return invoke({ ...context, services: remote.services }, 'workflow_run', input);
  };

  const first = await call();

  assert.deepEqual(await call(), first);
  assert.equal(rows.size, 1);
  assert.equal(f.requests.filter(item => item.init?.method === 'POST').length, 1);
  assert.equal([...rows.values()][0].value.specification.deployment.commit, sha);
  assert.equal([...rows.values()][0].value.specification.runtime.commit, runtime);
});

test('account principal uses current numeric identity/roles, not prefixes/installations; rotation preserves attempted admission', async () => {
  const f = fixture(true), rows = new Map<string, RemoteVersioned>(); let version = 0;
  const records: RemoteRecords = { async read(id) { return structuredClone(rows.get(id) ?? null); }, async page() { return { rows: [...rows.values()] }; },
    async replace(id, expected, raw) { if ((rows.get(id)?.version ?? null) !== expected) return null;

      const row = { value: await validateRemoteRecord(raw), version: String(++version) };

      rows.set(id, row);

      return structuredClone(row); } };
  const input = { workspace: 'one', key: 'rotate', workflow: 'development', input: { task: 'Controlled account', repos: ['app'] } };
  const call = () => invoke({ ...context, services: remoteServices(records, f.host()).services }, 'workflow_run', input);
  const first = await call();

  f.rotate(); assert.deepEqual(await call(), first);
  assert.equal(rows.size, 1); const row = [...rows.values()][0].value;

  assert.equal(row.installationId, undefined); assert.equal(row.accountScope, 'shared');
  assert.equal(f.requests.filter(request => request.init?.method === 'POST').length, 1);
  assert.ok(!f.requests.some(request => request.url.includes('/installations')));
  f.revoke(); await assert.rejects(call(), /effects denied|role denied/);
  await assert.rejects(f.host().principal({ ...context, actor: 'github:999' }), /user denied/);
});
test('production adapter rejects read grants, foreign actor, unknown member and catalog path traversal', async () => {
  const read = fixture();

  read.readOnly();
  await assert.rejects(read.host().principal(context), /Actions grant/);
  const role = fixture();

  role.revoke();
  await assert.rejects(role.host().principal(context), /role denied/);
  await assert.rejects(fixture().host().principal({ ...context, actor: 'github:999' }), /user denied/);
  const f = fixture(), host = f.host(), p = await host.principal(context);

  await assert.rejects(host.resolve({ workspace: 'one', key: 'x', workflow: 'development', input: { task: 'x', repos: ['outside'] } }, p), /member denied/);
  f.tamper();
  await assert.rejects(host.catalog(p), /relative path/);
  assert.equal(f.requests.filter(item => item.init?.method === 'POST').length, 0);
});

test('one captured binding per invocation, unselected denied repo does not preflight; selected API denial is concrete', async () => {
  const f = fixture(true);

  f.addUnselected(); f.deny('fixture/unselected');
  const host = f.host(), p = await host.principal(context);
  const spec = await host.resolve({ workspace: 'one', key: 'scoped', workflow: 'development', input: { task: 'controlled', repos: ['app'] } }, p);

  await host.authorize(spec, p); assert.equal(f.bindingCalls(), 1);
  assert(!f.requests.some(request => request.url.includes('/repos/fixture/unselected')));
  f.deny('fixture/source'); await assert.rejects(host.authorize(spec, p), /GET failed \(403\)/);
  assert.equal(f.bindingCalls(), 1);
});
