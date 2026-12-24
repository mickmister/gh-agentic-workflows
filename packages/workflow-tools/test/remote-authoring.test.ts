// Controlled provider effects only, not production qualification.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { githubAuthoring } from '../src/remote-authoring.ts';
import type { RemoteBinding } from '../src/remote-github.ts';
import { remoteTools } from '../src/remote-contract.ts';
import { invoke } from '../src/definitions.ts';
import { authoringStoreFixture } from './authoring-store-fixture.ts';

const base = 'a'.repeat(40), tip = 'b'.repeat(40), root = 'agent-workflows/authored';

function fixture() {
  const privateState = authoringStoreFixture();
  const binding: RemoteBinding = { workspace: 'one', accountScope: 'shared', engagement: 'engagement', workspaceRef: 'ws-' + '1'.repeat(32), members: ['123'],
    deployment: { repository: 'fixture/deployment', branch: 'main', workflow: '.github/workflows/remote.yml', catalog: 'agent-workflows/catalog.json' },
    runtime: { repository: 'fixture/runtime', commit: base, path: 'package.json' }, sources: [{ member: 'source', repository: 'fixture/source', branch: 'main' }],
    workflows: ['reader'], authoring: { member: 'deployment', root, policy: 'explicit' } };
  const principal = { actor: 'github:123', workspace: 'one', accountScope: 'shared', engagement: 'engagement', workspaceRef: binding.workspaceRef! };
  const entry = { descriptor: { id: 'reader', title: 'Reader', interfaceEncoding: 'spec-kit-native', inputSchema: { execution: { type: 'string' }, model: { type: 'string' } }, outputSchema: {}, capabilities: [], effects: 'read', qualification: [] },
    definition: root + '/workflow.yml', resources: [root + '/policy.json', root + '/prompt.md'], execution: { adapter: 'native-read', capabilities: ['agent-invoke'] } };
  const graph = `schema_version: '1.0'\nworkflow: {id: reader, name: Reader, version: '1'}\ninputs:\n  execution: {type: string}\n  model: {type: string}\nsteps:\n- id: read\n  type: workflow\n  workflow: agent-invocation\n  input:\n    execution_ref: '{{ inputs.execution }}'\n    invocation_key: read\n    logical_generation: one\n    harness: pi\n    model: '{{ inputs.model }}'\n    prompt_ref: ${root}/prompt.md\n    tool_policy_ref: ${root}/policy.json\n`;
  const contents = new Map([[entry.definition, graph], [entry.resources[0], '{"role":"reader","allowed":[]}'], [entry.resources[1], 'Read only.'], [binding.deployment.catalog, JSON.stringify({ version: 1, workflows: [entry] })]]);
  const snapshots = new Map([[base, contents]]), refs = new Map([['main', base]]);
  let draftTree = contents, sends = 0, validations = 0, losePatch = false;
  const missing = () => Object.assign(Error('missing'), { status: 404 });

  const api = async (route: string, method = 'GET', body?: any) => {
    if (method === 'GET' && route.endsWith('/commits/' + base)) return { tree: { sha: base } };

    if (method === 'POST' && route.endsWith('/trees')) { draftTree = new Map(contents); for (const item of body.tree) draftTree.set(item.path, item.content);

      return { sha: base }; }

    if (method === 'POST' && route.endsWith('/commits')) { snapshots.set(tip, draftTree);

      return { sha: tip }; }

    if (method === 'PATCH') { sends++; assert.equal(body.force, false); refs.set('main', body.sha);

      if (losePatch) throw Error('lost target ACK');

      return {}; }

    if (route.includes('/compare/')) return { status: 'diverged' };

    throw Error('Unexpected route ' + route);
  };

  const host = () => githubAuthoring(api, async pin => { const value = snapshots.get(pin.commit)?.get(pin.path);

    if (value === undefined) throw missing();

    return value; },
    async (_repo, branch) => { const value = refs.get(branch);

      if (!value) throw missing();

      return value; }, binding, principal, AbortSignal.timeout(10000), async () => { validations++; }, privateState.store);
  const files = () => [entry.definition, ...entry.resources].map(path => ({ path, text: contents.get(path)!, expected: base }));

  return { host, binding, principal, files, refs, counts: () => ({ sends, validations }), losePatch() { losePatch = true; }, loseFence() { privateState.loseEffect(); }, privateState };
}

test('authoring exact closure, stale/null versions, concurrent recovery and lost target ACK', async () => {
  const f = fixture();

  assert.equal((await f.host().read('reader')).files.length, 3);
  await assert.rejects(f.host().write({ repo: 'foreign', files: f.files() }), /policy/);
  for (const expected of [null, 'd'.repeat(40)]) await assert.rejects(f.host().write({ repo: 'deployment', files: f.files().map(file => ({ ...file, expected })) }), /expected version/);
  await assert.rejects(f.host().write({ repo: 'deployment', files: f.files().map(({ expected: _expected, ...rest }) => rest) }));
  await assert.rejects(f.host().write({ repo: 'deployment', files: f.files().slice(1) }), /closure/);
  await assert.rejects(f.host().write({ repo: 'deployment', files: [...f.files(), f.files()[0]] }), /path/);
  await assert.rejects(f.host().write({ repo: 'deployment', files: f.files().map(file => ({ ...file, path: '.github/escape.yml' })) }), /path/);
  const raw = { repo: 'deployment', files: f.files() }, [a, b] = await Promise.all([f.host().write(raw), f.host().write(raw)]);

  assert.deepEqual(a, b); assert.equal(f.refs.get('main'), base);
  assert.equal((await f.host().validate(a.branch, a.commit)).valid, true);
  await assert.rejects(f.host().validate(a.branch.replace(/.$/, 'z'), a.commit), /identity/);
  f.losePatch(); const published = await f.host().publish(a);

  assert.equal(published.state, 'published');
  assert.match(published.activation, /no execution permission/);
  assert.equal((await f.host().publish(a)).state, 'published'); assert.equal(f.counts().sends, 1);
});
test('lost private fence ACK, draft tampering and target advancement never replay publication', async () => {
  const f = fixture(), a = await f.host().write({ repo: 'deployment', files: f.files() });

  f.loseFence(); assert.equal((await f.host().publish(a)).state, 'uncertain');
  assert.equal((await f.host().publish(a)).state, 'uncertain'); assert.equal(f.counts().sends, 0);
  const g = fixture(), b = await g.host().write({ repo: 'deployment', files: g.files() });
  const saved = g.privateState.drafts.values().next().value!;

  saved.files.push({ path: '.github/escape.yml', text: 'denied' });
  await assert.rejects(g.host().publish(b), /integrity/); assert.equal(g.counts().sends, 0);
  const h = fixture(), c = await h.host().write({ repo: 'deployment', files: h.files() });

  h.refs.set('main', 'd'.repeat(40)); await assert.rejects(h.host().publish(c), /advanced/); assert.equal(h.counts().sends, 0);
});
test('private drafts accept workload above historical byte ceiling and bind actor, workspace and repository', async () => {
  const f = fixture(), files = f.files();

  files[2].text = 'x'.repeat(300000);
  const a = await f.host().write({ repo: 'deployment', files });

  assert.equal((await f.host().validate(a.branch, a.commit)).valid, true);
  assert.equal(f.privateState.drafts.size, 1);
  assert.equal(f.refs.size, 1, 'no private Git refs');
  f.principal.actor = 'github:456';
  await assert.rejects(f.host().validate(a.branch, a.commit), /identity/);
  f.principal.actor = 'github:123'; f.principal.workspace = 'foreign';
  await assert.rejects(f.host().validate(a.branch, a.commit), /identity/);
  f.principal.workspace = 'one'; f.binding.deployment.repository = 'foreign/deployment';
  await assert.rejects(f.host().validate(a.branch, a.commit), /identity/);
});

test('concurrent publishers claim one private target effect', async () => {
  const f = fixture(), a = await f.host().write({ repo: 'deployment', files: f.files() });
  const results = await Promise.all([f.host().publish(a), f.host().publish(a)]);

  assert(results.every(result => result.state === 'published' || result.state === 'uncertain'));
  assert.equal(f.counts().sends, 1);
  assert.equal(f.privateState.effects.size, 1);
});

test('flat draft validation rejects mixed/nested inputs before service and exposes authoring', async () => {
  for (const tool of ['workflow_read', 'workflow_write', 'workflow_publish']) assert(remoteTools.includes(tool as never));
  let calls = 0;
  const context = { actor: 'github:123', callId: 'fixture', signal: AbortSignal.timeout(10000), async authorize() {}, services: {
    async workflow_validate(raw: Record<string, unknown>) { calls++;

        return { valid: true, draft: { branch: raw.branch, commit: raw.commit }, definition: { repository: 'fixture/deployment', commit: tip, path: root + '/workflow.yml' } }; } } };

  await invoke(context, 'workflow_validate', { mode: 'draft', workspace: 'one', repo: 'deployment', branch: 'draft', commit: tip });
  for (const invalid of [{ mode: 'draft', workspace: 'one' }, { workspace: 'one', intent: {} }, { mode: 'draft', workspace: 'one', repo: 'deployment', branch: 'draft', commit: tip, workflow: 'reader' }]) await assert.rejects(invoke(context, 'workflow_validate', invalid));
  assert.equal(calls, 1);
});
