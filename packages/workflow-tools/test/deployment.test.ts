import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { loadDeployment, deploymentBounds, type DeploymentTransport } from '../src/deployment.ts';

const sha = 'a'.repeat(40);
const root = 'workflows/demo/';
const definition = root + 'workflow.yml';
const catalogPath = 'workflows/catalog.json';
const config = {
  deployment: { repository: 'private/deployment', commit: sha, path: catalogPath },
  runtime: { repository: 'private/runtime', commit: 'b'.repeat(40), path: 'release.json' },
  sources: [{ repo: 'deployment', repository: 'private/deployment', commit: 'c'.repeat(40) }],
  supportedCapabilities: [],
};
const text = `schema_version: '1.0'
workflow: {id: demo, name: Demo, version: '1'}
inputs:
  message: {type: string, required: true}
outputs:
  answer: {value: '{{ steps.unusual.output }}'}
requires: [shell, unknown-advisory]
steps:
  - id: unusual
    type: shell
    run: echo hello
`;

function fixture(overrides: Record<string, string | undefined> = {}) {
  const files: Record<string, string | undefined> = {
    [catalogPath]: JSON.stringify([{ path: definition }]), [definition]: text,
    [root + 'prompt.md']: 'Read ./not-a-reference.md and https://example.com (opaque prose).',
    [root + 'settings.yaml']: 'native: companion', [root + 'scripts/task.sh']: 'echo hello\n', ...overrides,
  };
  const reads: string[] = [], lists: string[] = [];
  const transport: DeploymentTransport = {
    async read(request) {
      assert.equal(request.repository, config.deployment.repository);
      assert.equal(request.commit, sha);
      assert.equal(request.maxBytes, deploymentBounds.fileBytes);
      reads.push(request.path);

      if (files[request.path] === undefined) throw new Error('Missing pinned blob');

      const { maxBytes: _, ...identity } = request;

      return { ...identity, type: 'file', text: files[request.path] };
    },
    async list(request) {
      lists.push(request.path);
      const { maxEntries: _, ...identity } = request;

      return { ...identity, entries: Object.keys(files).filter(file => file.startsWith(request.path + '/'))
        .map(path => ({ path, type: 'blob', mode: '100644' })) };
    },
  };

  return { transport, reads, lists };
}

test('native discovery includes YAML companions, keeps pins separate, and requires grants no authority', async () => {
  const f = fixture();
  const result = await loadDeployment(config, f.transport);

  assert.deepEqual(result.provenance, { runtime: config.runtime, deployment: config.deployment, sources: config.sources });
  const d = result.workflows[0].descriptor;

  assert.equal(d.definition.commit, sha);
  assert.equal(d.id, 'demo');
  assert.equal(d.interfaceEncoding, 'spec-kit-native');
  assert.equal(d.effects, 'workflow-owned');
  assert.deepEqual(d.capabilities, []);
  assert.deepEqual(d.inputSchema, { message: { type: 'string', required: true } });
  assert.deepEqual(d.outputSchema, { answer: { value: '{{ steps.unusual.output }}' } });
  assert.deepEqual(f.lists, ['workflows/demo']);
  assert.deepEqual(result.closure.map(file => file.pin.path), [catalogPath, definition, root + 'prompt.md', root + 'settings.yaml', root + 'scripts/task.sh']);
  assert.deepEqual(f.reads, result.closure.map(file => file.pin.path));
});
test('malformed authority is rejected before any transport access', async () => {
  for (const value of [{ ...config, runtime: undefined }, { ...config, deployment: { ...config.deployment, commit: 'main' } }, { ...config, deployment: { ...config.deployment, path: '../catalog.json' } }]) {
    const f = fixture();

    await assert.rejects(loadDeployment(value, f.transport));
    assert.deepEqual(f.reads, []); assert.deepEqual(f.lists, []);
  }
});
test('catalog ambiguity, duplication and bounds fail closed', async () => {
  for (const catalog of ['{}', '[{"path":"a","path":"b"}]', '[{"path":"../escape.yml"}]', JSON.stringify(Array(33).fill({ path: definition })), JSON.stringify([{ path: definition }, { path: definition }]), '[{"path":"x.yml","extra":true}]']) {
    await assert.rejects(loadDeployment(config, fixture({ [catalogPath]: catalog }).transport));
  }

  const second = root + 'second.yml';

  await assert.rejects(loadDeployment(config, fixture({ [catalogPath]: JSON.stringify([{ path: definition }, { path: second }]), [second]: text }).transport), /Duplicate workflow identity/);
});
test('strict YAML protections apply to native definitions', async () => {
  for (const bad of [text + '\nworkflow: {}', text + '\nextra: &e read', text + '\nextra: *missing', text + '\n---\na: b', text + '\nextra: !!str read', text + '\nextra: ' + '['.repeat(70) + '0' + ']'.repeat(70),
    text + '\nextra: {1: a, "1": b}', text + '\nextra: {true: a}', text + '\nextra: {null: a}', text + '\nextra: {? [a, b] : c}', text + '\nextra: {<<: {a: b}}', text + '\nextra: {"<<": {a: b}}']) {
    await assert.rejects(loadDeployment(config, fixture({ [definition]: bad }).transport));
  }

  await loadDeployment(config, fixture({ [definition]: text + '\nextra: {value: "<<"}' }).transport);
});
test('complete malformed inventories refuse before ANY definition or leaf fetch', async () => {
  const entry = { path: definition, type: 'blob', mode: '100644' };
  const cases = [
    { repository: 'other/repo' }, { commit: 'd'.repeat(40) }, { path: 'workflows/wrong' },
    { entries: [] }, { entries: [entry, entry] },
    ...['../secret', '/etc/passwd', root + '.git/config', root + '*.md', root + 'a%2fb', 'workflows/other/prompt.md', 'workflows/demo2/escape', root + 'a/'.repeat(64) + 'b'].map(path => ({ entries: [entry, { ...entry, path }] })),
    { entries: [entry, { ...entry, path: root + 'leaf' }, { ...entry, path: root + 'leaf/child' }] },
    ...['120000', '160000', '040000', '100600'].map(mode => ({ entries: [entry, { ...entry, path: root + 'bad', mode }] })),
    { entries: [entry, { ...entry, path: root + 'bad', type: 'commit' }] },
    { entries: Array.from({ length: 256 }, (_, i) => ({ ...entry, path: root + i })) },
  ];

  for (const override of cases) {
    const f = fixture();
    const list = f.transport.list;

    f.transport.list = async request => ({ ...await list(request) as object, ...override });
    await assert.rejects(loadDeployment(config, f.transport));
    assert.deepEqual(f.reads, [catalogPath], JSON.stringify(override));
  }

  const f = fixture();

  f.transport.list = async () => { throw new Error('Missing tree'); };

  await assert.rejects(loadDeployment(config, f.transport), /Missing tree/);
  assert.deepEqual(f.reads, [catalogPath]);
});
test('all roots validate before resources and union count is bounded', async () => {
  const second = 'workflows/second/workflow.yml';
  const f = fixture({ [catalogPath]: JSON.stringify([{ path: definition }, { path: second }]), [second]: text });
  const list = f.transport.list;

  f.transport.list = async request => request.path === 'workflows/second' ? { ...config.deployment, path: request.path, entries: [] } : list(request);
  await assert.rejects(loadDeployment(config, f.transport), /Missing definition/);
  assert.deepEqual(f.reads, [catalogPath]);
});
test('size, NUL, missing bytes and exact blob identity remain bounded', async () => {
  for (const value of [undefined, 'é'.repeat(64001), '\0']) {
    await assert.rejects(loadDeployment(config, fixture({ [root + 'prompt.md']: value }).transport));
  }

  const many = Object.fromEntries(Array.from({ length: 18 }, (_, i) => [root + i + '.md', 'x'.repeat(127999)]));

  await assert.rejects(loadDeployment(config, fixture(many).transport), /size/);

  for (const override of [{ commit: 'd'.repeat(40) }, { repository: 'other/repo' }, { path: 'wrong' }, { type: 'symlink' }]) {
    const f = fixture(); const read = f.transport.read;

    f.transport.read = async request => ({ ...await read(request) as object, ...override });
    await assert.rejects(loadDeployment(config, f.transport));
  }
});
test('multiple catalog definitions share one tree and one deduplicated closure', async () => {
  const second = root + 'second.yml';
  const f = fixture({ [catalogPath]: JSON.stringify([{ path: definition }, { path: second }]), [second]: text.replace('id: demo', 'id: second') });
  const result = await loadDeployment(config, f.transport);

  assert.deepEqual(result.workflows.map(workflow => workflow.descriptor.id), ['demo', 'second']);
  assert.deepEqual(f.lists, ['workflows/demo']);
  assert.equal(new Set(f.reads).size, f.reads.length);
  assert.equal(result.closure.length, 6);
  assert(result.workflows[0].resources.some(resource => resource.pin.path === second));
  assert(result.workflows[1].resources.some(resource => resource.pin.path === definition));
});
test('closure accepts exactly 256 files and rejects 257 before resource fetch', async () => {
  for (const count of [251, 252]) {
    const f = fixture(Object.fromEntries(Array.from({ length: count }, (_, i) => [root + i + '.md', 'leaf'])));

    if (count === 251) assert.equal((await loadDeployment(config, f.transport)).closure.length, 256);
    else {
      await assert.rejects(loadDeployment(config, f.transport), /Resource count/);
      assert.deepEqual(f.reads, [catalogPath]);
    }
  }
});
test('nested selected package roots deduplicate shared closure and aggregate count spans roots', async () => {
  const nested = root + 'nested/workflow.yml';
  const catalog = JSON.stringify([{ path: definition }, { path: nested }]);
  const f = fixture({ [catalogPath]: catalog, [nested]: text.replace('id: demo', 'id: nested'), [root + 'nested/companion.yml']: 'companion: true' });
  const result = await loadDeployment(config, f.transport);

  assert.deepEqual(f.lists, ['workflows/demo', 'workflows/demo/nested']);
  assert.equal(result.closure.length, 7);
  assert.equal(new Set(f.reads).size, f.reads.length);
  const other = 'workflows/other/workflow.yml';
  const large = fixture({ [catalogPath]: JSON.stringify([{ path: definition }, { path: other }]), [other]: text.replace('id: demo', 'id: other'),
    ...Object.fromEntries(Array.from({ length: 126 }, (_, i) => [root + i + '.md', 'leaf'])),
    ...Object.fromEntries(Array.from({ length: 126 }, (_, i) => ['workflows/other/' + i + '.md', 'leaf'])),
  });

  await assert.rejects(loadDeployment(config, large.transport), /Resource count/);
  assert.deepEqual(large.reads, [catalogPath]);
});
test('deployment loader bundles for browser/workerd without Node or external imports', async () => {
  const result = await build({ entryPoints: ['src/deployment.ts'], bundle: true, write: false, platform: 'browser', conditions: ['browser', 'workerd'], format: 'esm', target: 'es2022', metafile: true });

  assert(Object.values(result.metafile!.outputs).every(output => output.imports.length === 0));
});
