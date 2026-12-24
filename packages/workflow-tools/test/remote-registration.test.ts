// Finite controlled GitHub transport; real pinned native validation, never live qualification.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { githubRemoteHost, type RemoteBinding } from '../src/remote-github.ts';
import { validateRemoteDraft } from '../../workflow-runtime/src/remote-draft-validation.ts';
import type { Invocation } from '../src/definitions.ts';
import { authoringStoreFixture } from './authoring-store-fixture.ts';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createWorkflowMcpHandler } from '../src/mcp.ts';
import { remoteServices } from '../src/remote-services.ts';
import { remoteTools } from '../src/remote-contract.ts';

const base = 'a'.repeat(40), sha = 'b'.repeat(40), root = 'agent-workflows/authored/new-reader';

function fixture(schema?: string) {
  const privateState = authoringStoreFixture();
  const binding: RemoteBinding = { workspace: 'one', accountScope: 'shared', engagement: 'engagement', workspaceRef: 'ws-' + '1'.repeat(32), members: ['123'],
    deployment: { repository: 'fixture/deployment', branch: 'main', workflow: '.github/workflows/remote.yml', catalog: 'agent-workflows/catalog.json' },
    runtime: { repository: 'fixture/runtime', commit: base, path: 'package.json' }, sources: [{ member: 'source', repository: 'fixture/source', branch: 'main' }],
    workflows: ['existing'], authoring: { member: 'deployment', root: 'agent-workflows/authored', policy: 'explicit' } };
  const registration = { descriptor: { id: 'new-reader', title: 'New Reader', interfaceEncoding: 'spec-kit-native', inputSchema: { execution: { type: 'string' }, model: { type: 'string' } }, outputSchema: {}, capabilities: [], effects: 'read', qualification: [] },
    definition: root + '/workflow.yml', resources: [root + '/policy.json', root + '/prompt.md'], execution: { adapter: 'native-read', capabilities: ['agent-invoke'] } };
  const graph = `schema_version: '1.0'
workflow: {id: new-reader, name: New Reader, version: 0.1.0}
inputs:
  execution: {type: string}
  model: {type: string}
steps:
- id: read
  type: workflow
  workflow: agent-invocation
  input:
    execution_ref: '{{ inputs.execution }}'
    invocation_key: read
    logical_generation: one
    harness: pi
    model: '{{ inputs.model }}'
    prompt_ref: ${root}/prompt.md
    tool_policy_ref: ${root}/policy.json
`;
  const files = [{ path: registration.definition, expected: null, text: graph }, { path: registration.resources[0], expected: null, text: '{"role":"reader","allowed":[]}' }, { path: registration.resources[1], expected: null, text: 'Read only.' }];

  if (schema !== undefined) {
    const path = root + '/result.schema.json';

    registration.resources.push(path);
    files.push({ path, expected: null, text: schema });
    files[0].text += `    result_schema_ref: ${path}\n`;
  }

  const initial = new Map([[binding.deployment.catalog, JSON.stringify({ version: 1, workflows: [] })]]);
  const snapshots = new Map([[base, initial]]), refs = new Map([['main', base]]);
  let tree = new Map(initial), message = '', patches = 0, nativeCalls = 0, writes = 0;

  const fetcher: typeof fetch = async (input, options) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);

    if (options?.body !== undefined && typeof options.body !== 'string') throw Error('Expected JSON body');

    const route = decodeURIComponent(url.pathname), body = options?.body ? JSON.parse(options.body) : undefined;
    const method = options?.method ?? 'GET';

    if (method !== 'GET') writes++;

    if (route === '/user') return Response.json({ id: 123, login: 'fixture' });

    if (route.endsWith('/permission')) return Response.json({ permission: 'write' });

    if (route === '/repos/fixture/deployment') return Response.json({ full_name: 'fixture/deployment', permissions: { push: true } });

    if (route.includes('/contents/')) {
      const value = snapshots.get(url.searchParams.get('ref')!)?.get(route.split('/contents/')[1]);

      return value === undefined ? Response.json({}, { status: 404 }) : Response.json({ type: 'file', encoding: 'base64', size: Buffer.byteLength(value), content: Buffer.from(value).toString('base64') });
    }

    if (route.includes('/git/ref/heads/')) {
      const value = refs.get(route.split('/git/ref/heads/')[1]);

      return value ? Response.json({ object: { sha: value } }) : Response.json({}, { status: 404 });
    }

    if (method === 'POST' && route.endsWith('/trees')) {
      tree = new Map(initial); for (const item of body.tree) tree.set(item.path, item.content);

      return Response.json({ sha: base });
    }

    if (method === 'POST' && route.endsWith('/commits')) {
      message = body.message; snapshots.set(sha, tree);

      return Response.json({ sha });
    }

    if (method === 'POST' && route.endsWith('/refs')) {
      const branch = body.ref.slice('refs/heads/'.length);

      if (refs.has(branch)) return Response.json({}, { status: 422 });

      refs.set(branch, body.sha);

      return Response.json({});
    }

    if (method === 'PATCH') { patches++; assert.equal(body.force, false); refs.set('main', body.sha);

      return Response.json({}); }

    if (route.endsWith('/commits/' + base)) return Response.json({ tree: { sha: base } });

    if (route.endsWith('/commits/' + sha)) return Response.json({ message, parents: [{ sha: base }] });

    if (route.endsWith(`/compare/${base}...${sha}`)) return Response.json({ total_commits: 1, files: [...tree.keys()].map(filename => ({ filename, status: initial.has(filename) ? 'modified' : 'added' })) });

    throw Error('Unexpected fixture request ' + method + ' ' + route);
  };

  const context: Invocation = { actor: 'github:123', callId: 'registration', signal: AbortSignal.timeout(30000), async authorize() {}, services: {} };

  async function host() {
    const h = githubRemoteHost({ async binding() { return binding; }, async token() { return 'fixture'; }, async thread() { return undefined; },
      authoringStore: privateState.store,
      async validateDraft(bundle, signal) { nativeCalls++; await validateRemoteDraft(bundle, signal); } }, fetcher);

    return { h, p: await h.principal(context) };
  }

  return { binding, registration, files, host, refs, snapshots, initial, counts: () => ({ patches, nativeCalls, writes }) };
}

test('official MCP authoring transport validates private draft with pinned Spec Kit and publishes controlled target', async () => {
  const f = fixture('{"type":"object","properties":{"summary":{"type":"string"}},"required":["summary"],"additionalProperties":false}');
  const records = { async read() { return null; }, async replace() { return null; }, async page() { return { rows: [] }; } };
  const handler = await createWorkflowMcpHandler(async (callId, signal) => {
    const { h } = await f.host();
    // Fixture host was authenticated once; use its verified principal for this
    // invocation, matching production per-call host lifetime.
    const p = { actor: 'github:123', workspace: 'one', accountScope: 'shared', engagement: 'engagement', workspaceRef: f.binding.workspaceRef! };

    h.principal = async () => p;

    return { callId, signal, actor: p.actor, async authorize() {}, services: remoteServices(records, h).services };
  }, remoteTools, () => true);
  const client = new Client({ name: 'authoring-controlled-fixture', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });

  try {
    await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1/mcp'), { fetch: (url, init) => handler.fetch(new Request(url, init)) }));
    const written = await client.callTool({ name: 'workflow_write', arguments: { workspace: 'one', repo: 'deployment', files: f.files, registration: f.registration } });

    assert.equal(written.isError, undefined, JSON.stringify(written));
    const draft = written.structuredContent as { branch: string; commit: string };

    assert.equal(f.snapshots.size, 1, 'draft payload has not entered Git');
    const validated = await client.callTool({ name: 'workflow_validate', arguments: { mode: 'draft', workspace: 'one', repo: 'deployment', branch: draft.branch, commit: draft.commit } });

    assert.equal(validated.isError, undefined, JSON.stringify(validated));
    const published = await client.callTool({ name: 'workflow_publish', arguments: { workspace: 'one', repo: 'deployment', branch: draft.branch, commit: draft.commit } });

    assert.equal(published.isError, undefined, JSON.stringify(published));
    assert.equal((published.structuredContent as { state: string }).state, 'published');
    const read = await client.callTool({ name: 'workflow_read', arguments: { workspace: 'one', workflow: 'new-reader' } });

    assert.equal(read.isError, true, 'publication cannot authorize execution/read grant');
    f.binding.workflows.push('new-reader');
    const activated = await client.callTool({ name: 'workflow_read', arguments: { workspace: 'one', workflow: 'new-reader' } });

    assert.equal(activated.isError, undefined, JSON.stringify(activated));
    assert.equal((activated.structuredContent as { files: unknown[] }).files.length, 4);
    assert.equal(f.counts().patches, 1);
  } finally { await client.close(); await handler.dispose(); }
});

test('host rejects every malformed or strict-invalid schema before publication effects', async () => {
  for (const schema of ['this is not JSON', '{"type":"not-a-type"}', '{"unknownKeyword":true}']) {
    const f = fixture(schema), { h, p } = await f.host();
    const draft = await h.writeWorkflow!({ repo: 'deployment', files: f.files, registration: f.registration }, p) as Record<string, unknown>;

    await assert.rejects(h.validateWorkflowDraft!({ ...draft, repo: 'deployment' }, p), /Invalid managed result schema/);
    await assert.rejects(h.publishWorkflow!({ ...draft, repo: 'deployment' }, p), /Invalid managed result schema/);
    assert.equal(f.counts().writes, 0, 'no Git preparation or target effects');
    assert.equal(f.refs.get('main'), base);
  }
});

test('official MCP rejects malformed and strict-invalid schema validation and publication', async () => {
  for (const schema of ['this is not JSON', '{"type":"not-a-type"}', '{"unknownKeyword":true}']) {
    const f = fixture(schema);
    const records = { async read() { return null; }, async replace() { return null; }, async page() { return { rows: [] }; } };
    const handler = await createWorkflowMcpHandler(async (callId, signal) => {
      const { h, p } = await f.host();

      h.principal = async () => p;

      return { callId, signal, actor: p.actor, async authorize() {}, services: remoteServices(records, h).services };
    }, remoteTools, () => true);
    const client = new Client({ name: 'invalid-schema-fixture', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });

    try {
      await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1/mcp'), { fetch: (url, init) => handler.fetch(new Request(url, init)) }));
      const written = await client.callTool({ name: 'workflow_write', arguments: { workspace: 'one', repo: 'deployment', files: f.files, registration: f.registration } });

      assert.equal(written.isError, undefined, JSON.stringify(written));
      const draft = written.structuredContent as { branch: string; commit: string };

      for (const name of ['workflow_validate', 'workflow_publish']) {
        const result = await client.callTool({ name, arguments: { workspace: 'one', repo: 'deployment', branch: draft.branch, commit: draft.commit, ...(name === 'workflow_validate' ? { mode: 'draft' } : {}) } });

        assert.equal(result.isError, true, JSON.stringify(result));
        assert.match(JSON.stringify(result), /Invalid managed result schema/);
      }

      assert.equal(f.counts().writes, 0);
      assert.equal(f.refs.get('main'), base);
    } finally { await client.close(); await handler.dispose(); }
  }
});

test('create-only registration round trip uses real pinned Spec Kit, preserves grants and rejects foreign validation selector', async () => {
  const f = fixture(), grants = JSON.stringify({ workflows: f.binding.workflows, sources: f.binding.sources, execution: f.binding.execution });
  const { h, p } = await f.host();
  const draft = await h.writeWorkflow!({ repo: 'deployment', files: f.files, registration: f.registration }, p) as { branch: string; commit: string };

  assert.equal(f.refs.get('main'), base);
  await assert.rejects(h.validateWorkflowDraft!({ ...draft, repo: 'foreign' }, p), /repository policy/);
  assert.equal(f.counts().nativeCalls, 0);
  await h.validateWorkflowDraft!({ ...draft, repo: 'deployment' }, p);
  const result = await h.publishWorkflow!({ ...draft, repo: 'deployment' }, p) as { state: string; activation: string; definition: { commit: string } };

  assert.equal(result.state, 'published'); assert.equal(result.definition.commit, sha); assert.match(result.activation, /no execution permission/);
  assert.equal(f.counts().patches, 1); assert.equal(f.counts().nativeCalls, 2);
  assert.equal(JSON.stringify({ workflows: f.binding.workflows, sources: f.binding.sources, execution: f.binding.execution }), grants);
  const catalog = JSON.parse(f.snapshots.get(sha)!.get(f.binding.deployment.catalog)!);

  assert.deepEqual(catalog.workflows, [f.registration]);
  await assert.rejects(h.readWorkflow!('new-reader', p), /denied/);
  await assert.rejects(h.resolve({ workspace: 'one', key: 'not-authorized', workflow: 'new-reader', input: {} }, p), /denied/);
});
test('registration rejects catalog collisions, stale create versions, capability widening and incomplete closure', async () => {
  for (const mode of ['catalog', 'version', 'capability', 'missing'] as const) {
    const f = fixture(), { h, p } = await f.host();

    if (mode === 'catalog') f.initial.set(f.binding.deployment.catalog, JSON.stringify({ version: 1, workflows: [f.registration] }));

    const files = mode === 'missing' ? f.files.slice(0, 2) : mode === 'version' ? f.files.map(file => ({ ...file, expected: base })) : f.files;
    const registration = mode === 'capability' ? { ...f.registration, execution: { adapter: 'native-read', capabilities: ['source-git-write'] } } : f.registration;

    await assert.rejects(h.writeWorkflow!({ repo: 'deployment', files, registration }, p), /conflict|create-only|capability|closure/);
    assert.equal(f.counts().patches, 0); assert.equal(f.counts().nativeCalls, 0);
  }
});
test('draft publication rejects graph/interface/resource escapes before any target effect', async () => {
  for (const mode of ['shell', 'interface', 'resource', 'policy'] as const) {
    const f = fixture(), { h, p } = await f.host();

    if (mode === 'shell') f.files[0].text = f.files[0].text.replace('type: workflow', 'type: shell');

    if (mode === 'interface') f.registration.descriptor.inputSchema.model.type = 'number';

    if (mode === 'resource') f.files[0].text = f.files[0].text.replace(root + '/prompt.md', root + '/missing.md');

    if (mode === 'policy') f.files[1].text = '{"role":"reader","allowed":["shell"]}';

    const draft = await h.writeWorkflow!({ repo: 'deployment', files: f.files, registration: f.registration }, p) as Record<string, unknown>;

    await assert.rejects(h.validateWorkflowDraft!({ ...draft, repo: 'deployment' }, p));
    await assert.rejects(h.publishWorkflow!({ ...draft, repo: 'deployment' }, p));
    assert.equal(f.counts().patches, 0); assert.equal(f.refs.get('main'), base);
  }
});
test('real pinned validator rejects invalid dependency interface and missing definition with distinct diagnostics', async () => {
  const f = fixture();
  const files = f.files.map(file => ({ path: file.path, text: file.text }));
  const signal = AbortSignal.timeout(15000);

  await validateRemoteDraft({ definition: f.registration.definition, files }, signal);
  files[0].text = files[0].text.replace('    invocation_key: read', '    unsupported_native_input: read');
  await assert.rejects(validateRemoteDraft({ definition: f.registration.definition, files }, signal),
    /Pinned Spec Kit invalid-native: Undeclared inputs for workflow 'agent-invocation': \['unsupported_native_input'\]/);
  await assert.rejects(validateRemoteDraft({ definition: f.registration.definition, files: files.slice(1) }, signal),
    /Pinned Spec Kit missing-definition: Native definition is missing/);
});
