// Controlled conditional-store/GitHub effects. NOT live S3/GitHub acceptance.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
// @ts-expect-error Build-only ESM audit has no declaration file.
import { portableRemotePlugin, assertPortableRemote } from '../portable-remote.mjs';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createWorkflowMcpHandler } from '../src/mcp.ts';
import { invoke, type Invocation } from '../src/definitions.ts';
import { receipt } from '../src/contracts.ts';
import { remoteServices, type RemoteHost, type RemoteRecords } from '../src/remote-services.ts';
import { remoteTools, validateRemoteRecord, type RemoteVersioned } from '../src/remote-contract.ts';

const origin = { id: '11111111-1111-4111-8111-111111111111', causes: [] };

function fixture() {
  const rows = new Map<string, RemoteVersioned>();
  let version = 0, resolutions = 0, sends = 0, defaults = 'a', revoked = false;
  let loseCreate = false, loseAttempt = false, failBeforeAttempt = false, loseDispatch = false;
  const records: RemoteRecords = {
    async read(id) { return structuredClone(rows.get(id) ?? null); },
    async replace(id, expected, value) {
      if (failBeforeAttempt && value.phase === 'attempted') throw Error('storage offline before claim');

      if ((rows.get(id)?.version ?? null) !== expected) return null;

      const row = { version: String(++version), value: await validateRemoteRecord(structuredClone(value)) };

      rows.set(id, row);

      if (loseCreate && expected === null) { loseCreate = false;

        throw Error('lost create ACK'); }

      if (loseAttempt && value.phase === 'attempted') { loseAttempt = false;

        throw Error('lost attempt ACK'); }

      return structuredClone(row);
    },
    async page(scope) { return { rows: structuredClone([...rows.values()].filter(row => row.value.actor === scope.actor && row.value.specification.intent.workspace === scope.workspace)) }; },
  };
  const pin = () => ({ repository: 'fixture/runtime', commit: defaults.repeat(40), path: 'runtime.json' });
  const definition = () => ({ repository: 'fixture/deployment', commit: defaults.repeat(40), path: 'agent-workflows/development.yml' });
  const host: RemoteHost = {
    async principal(context) { return { actor: context.actor, installationId: 7, workspace: context.callId.split(':')[0] }; },
    async thread() { return origin; },
    async authorize(spec) {
      if (revoked || spec.deployment.repository !== 'fixture/deployment' || spec.deployment.ref !== 'refs/heads/accepted'
        || spec.runtime.repository !== 'fixture/runtime' || spec.definition.repository !== 'fixture/deployment'
        || spec.resolved.sources.some(source => source.repository !== 'fixture/source')) throw Error('Current grants denied');
    },
    async catalog() { return [{ id: 'development', title: 'Controlled managed definition', definition: definition(), interfaceEncoding: 'spec-kit-native',
      inputSchema: {}, outputSchema: {}, capabilities: [], effects: 'source-write', qualification: ['fixture transport only'] }]; },
    async resolve(input) {
      resolutions++;
      const runtime = pin(), selected = definition();

      return { version: 1, intent: input, deployment: { repository: 'fixture/deployment', ref: 'refs/heads/accepted', commit: defaults.repeat(40), workflow: '.github/workflows/remote.yml' },
        runtime, definition: selected, resources: [selected],
        resolved: { intent: input, runtime, definition: selected, sources: [{ repo: 'app', repository: 'fixture/source', commit: defaults.repeat(40) }],
          policies: { standaloneResult: 'receipt', onboardingStorage: 'configured-store', workflowPublication: 'explicit' } } };
    },
    async dispatch() { sends++;

      if (loseDispatch) throw Error('lost dispatch ACK'); },
    async evidence() { return { transport: 'controlled-fixture', nativeCompletion: false }; },
  };

  function instance(workspace = 'one', actor = 'github:123') {
    const remote = remoteServices(records, host);
    const context: Invocation = { actor, callId: workspace + ':call', signal: new AbortController().signal, async authorize() {}, services: remote.services };

    return { context, remote, run: (key = 'request') => invoke(context, 'workflow_run', { workspace, key, workflow: 'development', input: { task: 'controlled' } }) };
  }

  return { rows, records, host, instance, counts: () => ({ resolutions, sends }), defaults(value: string) { defaults = value; }, revoke() { revoked = true; },
    lostCreate() { loseCreate = true; }, lostAttempt() { loseAttempt = true; }, offline(value: boolean) { failBeforeAttempt = value; }, lostDispatch() { loseDispatch = true; } };
}

test('REMOTE-01: two workspaces; frozen retry survives changed defaults/catalog', async () => {
  const f = fixture(), one = f.instance(), two = f.instance('two');
  const [a, b] = await Promise.all([one.run(), two.run()]);

  assert.notEqual(a.id, b.id);
  f.defaults('b');
  assert.deepEqual(await f.instance().run(), a);
  assert.equal(f.counts().resolutions, 2);
  const c = receipt.parse(await one.run('new'));

  assert.equal(c.resolved.runtime.commit, 'b'.repeat(40));
  assert.equal(f.rows.get(c.id)!.value.specification.deployment.repository, 'fixture/deployment');
  assert.equal(c.resolved.runtime.repository, 'fixture/runtime');
});

test('REMOTE-02: concurrent callers use canonical Devframe invocation, one effect and immutable intent/context', async () => {
  const f = fixture();
  const results = await Promise.all(Array.from({ length: 12 }, () => f.instance().run()));

  assert.equal(new Set(results.map(value => value.id)).size, 1);
  assert.equal(f.counts().sends, 1);
  await assert.rejects(invoke(f.instance().context, 'workflow_run', { workspace: 'one', key: 'request', workflow: 'development', input: { task: 'changed' } }), /key conflict/);
  f.host.thread = async () => ({ ...origin, causes: ['different action'] });
  await assert.rejects(f.instance().run(), /key conflict/);
});

test('REMOTE-03: known-unsent survives crash; explicit fresh-instance retry can claim; lost ACK never blindly sends', async () => {
  const f = fixture();

  f.offline(true); f.lostCreate();
  const first = receipt.parse(await f.instance().run());

  assert.equal(f.rows.get(first.id)!.value.phase, 'known-unsent');
  assert.equal(f.counts().sends, 0);
  f.offline(false);
  await f.instance().run(); await f.instance().run();
  assert.equal(f.counts().sends, 1);
  const lost = fixture();

  lost.lostAttempt();
  await lost.instance().run(); await lost.instance().run();
  assert.equal(lost.counts().sends, 0); // Attempt may be stranded, never duplicate.
  assert.equal([...lost.rows.values()][0].value.phase, 'attempted');
  const dispatch = fixture();

  dispatch.lostDispatch();
  await assert.rejects(dispatch.instance().run(), /lost dispatch ACK/);
  await dispatch.instance().run();
  assert.equal(dispatch.counts().sends, 1);
});

test('REMOTE-04: current grants apply to old reads/retries; unknown and tampered refs fail closed', async () => {
  const f = fixture(), first = receipt.parse(await f.instance().run());

  await assert.rejects(invoke(f.instance('two').context, 'workflow_status', { id: first.id }), /scope/);
  await assert.rejects(invoke(f.instance('one', 'github:999').context, 'workflow_status', { id: first.id }), /scope/);
  await assert.rejects(invoke(f.instance().context, 'workflow_status', { id: 'unknown' }), /unavailable/);
  await assert.rejects(invoke(f.instance().context, 'workflow_run', { workspace: 'one', key: 'other', workflow: 'arbitrary-actions', input: {} }), /managed/);
  const row = f.rows.get(first.id)!;

  row.value.specification.deployment.ref = 'refs/heads/tampered';
  await assert.rejects(f.instance().run(), /integrity/);
  row.value.specification.deployment.ref = 'refs/heads/accepted';
  f.revoke();
  await assert.rejects(f.instance().run(), /grants/);
  await assert.rejects(invoke(f.instance().context, 'workflow_status', { id: first.id }), /grants/);
});

test('REMOTE-05: fresh runtime discovers thread from authoritative records without profile or provider ID', async () => {
  const f = fixture(), first = receipt.parse(await f.instance().run());
  // Moving transcript storage changes no logical ID and requires no journal.
  const page = await f.instance().remote.threadPage(f.instance().context, origin.id);

  assert.deepEqual(page.rows.map(row => row.id), [first.id]);
  assert.equal(page.rows[0].receipt.provider, undefined);
  assert.equal(page.rows[0].specification.thread!.id, origin.id);
  assert.deepEqual((await f.instance('two').remote.threadPage(f.instance('two').context, origin.id)).rows, []);
  f.revoke();
  await assert.rejects(f.instance().remote.threadPage(f.instance().context, origin.id), /grants/);
});

test('REMOTE-06: real canonical MCP handshake/list/read with controlled host, no dispatch', async () => {
  const f = fixture();
  const handler = await createWorkflowMcpHandler(async (callId, signal) => ({ ...f.instance().context, callId: 'one:' + callId, signal }), remoteTools, () => true);
  const client = new Client({ name: 'remote-controlled-fixture', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });

  try {
    await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1/mcp'), {
      fetch: (url, init) => handler.fetch(new Request(url, init)),
    }));
    assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(), [...remoteTools].sort());
    const result = await client.callTool({ name: 'workflow_list', arguments: { workspace: 'one' } });

    assert.equal(result.isError, undefined);
    assert.match(JSON.stringify(result.structuredContent), /Controlled managed definition/);
    assert.equal(f.counts().sends, 0);
  } finally { await client.close(); await handler.dispose(); }
});

test('REMOTE-06 browser entry: real remote services + canonical definitions bundle without Node/local dependencies', async () => {
  const bundle = await build({ absWorkingDir: new URL('..', import.meta.url).pathname, entryPoints: ['src/remote-services.ts', 'src/remote-github.ts'], outdir: 'remote-browser-proof', bundle: true, platform: 'browser', format: 'esm', write: false, metafile: true,
    plugins: [portableRemotePlugin], define: { 'process.env.NODE_ENV': '"production"' } });

  assertPortableRemote(bundle);
  const inputs = Object.keys(bundle.metafile!.inputs);

  assert.ok(inputs.some(path => path.endsWith('/definitions.ts')));
  assert.ok(inputs.every(path => !/workflow-runtime|local-host|node:/.test(path)));
  assert.ok(bundle.outputFiles[0].contents.length > 0);
});
