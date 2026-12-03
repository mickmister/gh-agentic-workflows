import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { loadDeployment, deploymentBounds } from '../src/deployment.ts';
const sha = 'a'.repeat(40);
const root = 'workflows/demo/';
const definition = root + 'workflow.yml';
const catalogPath = 'workflows/catalog.json';
const config = {
  deployment: { repository: 'private/deployment', commit: sha, path: catalogPath },
  runtime: { repository: 'private/runtime', commit: 'b'.repeat(40), path: 'release.json' },
  sources: [{ repo: 'deployment', repository: 'private/deployment', commit: 'c'.repeat(40) }],
  supportedCapabilities: ['pi-native'],
};
const text = `schema_version: '1.0'
workflow: {id: demo, name: Demo, version: '1'}
x-host:
  inputSchema: {type: object}
  outputSchema: {type: object}
  capabilities: [pi-native]
  effects: read
  qualification: []
  module: workflows/demo/binding.ts
x-portable:
  files: [workflows/demo/prompt.md, workflows/demo/binding.ts]
steps: []
`;
function fixture(overrides: Record<string, string | undefined> = {}) {
  const files: Record<string, string | undefined> = {
    [catalogPath]: JSON.stringify([{ path: definition }]),
    [definition]: text,
    [root + 'prompt.md']: 'Read ./not-a-reference.md and https://example.com (opaque prose).',
    [root + 'binding.ts']: 'export const candidate = true;',
    ...overrides,
  };
  const reads: string[] = [];
  const read = async (request: Parameters<Parameters<typeof loadDeployment>[1]>[0]) => {
    assert.equal(request.repository, config.deployment.repository);
    assert.equal(request.commit, sha);
    assert.equal(request.maxBytes, deploymentBounds.fileBytes);
    reads.push(request.path);
    if (files[request.path] === undefined) throw new Error('Missing pinned blob');
    const { maxBytes: _, ...identity } = request;
    return { ...identity, type: 'file', text: files[request.path] };
  };
  return { read, reads };
}
test('exact pinned closure keeps runtime, definition and source identities separate', async () => {
  const f = fixture();
  const result = await loadDeployment(config, f.read);
  assert.deepEqual(result.provenance, { runtime: config.runtime, deployment: config.deployment, sources: config.sources });
  assert.equal(result.workflows[0].descriptor.definition.commit, sha);
  assert.equal(result.workflows[0].descriptor.id, 'demo');
  assert.deepEqual(result.closure.map(file => file.pin.path), [catalogPath, definition, root + 'prompt.md', root + 'binding.ts']);
  assert.deepEqual(f.reads, result.closure.map(file => file.pin.path));
});
test('malformed authority is rejected before any transport access', async () => {
  for (const value of [{ ...config, runtime: undefined }, { ...config, deployment: { ...config.deployment, commit: 'main' } }, { ...config, deployment: { ...config.deployment, path: '../catalog.json' } }]) {
    const f = fixture();
    await assert.rejects(loadDeployment(value, f.read));
    assert.deepEqual(f.reads, []);
  }
});
test('catalog ambiguity, duplication and bounds fail closed', async () => {
  for (const catalog of ['{}', '[{"path":"a","path":"b"}]', '[{"path":"../escape.yml"}]', JSON.stringify(Array(33).fill({ path: definition })), JSON.stringify([{ path: definition }, { path: definition }]), '[{"path":"x.yml","extra":true}]']) {
    await assert.rejects(loadDeployment(config, fixture({ [catalogPath]: catalog }).read));
  }
  const second = root + 'second.yml';
  await assert.rejects(loadDeployment(config, fixture({ [catalogPath]: JSON.stringify([{ path: definition }, { path: second }]), [second]: text }).read), /Duplicate workflow identity/);
});
test('real YAML ambiguity and unsupported declarations are rejected', async () => {
  for (const bad of [text + '\nworkflow: {}', text.replace('effects: read', 'effects: &e read'), text.replace('effects: read', 'effects: *missing'), text + '\n---\na: b', text.replace('effects: read', 'effects: !!str read'), text + '\nextra: ' + '['.repeat(70) + '0' + ']'.repeat(70), text.replace('capabilities: [pi-native]', 'capabilities: [unknown]'), text.replace('effects: read', 'effects: execute'), text.replace('files: [', 'unknown: true\n  files: [')]) {
    await assert.rejects(loadDeployment(config, fixture({ [definition]: bad }).read));
  }
});
test('escaping, cyclic, ambiguous, missing and unbounded resources fail', async () => {
  for (const resource of ['../secret', '/etc/passwd', 'workflows/other/prompt.md', root + '.git/config', root + '*.md', root + 'a%2fb', definition, root + 'nested.yml', root + 'a.md, ' + root + 'a.md']) {
    const bad = text.replace('workflows/demo/prompt.md, workflows/demo/binding.ts', resource);
    await assert.rejects(loadDeployment(config, fixture({ [definition]: bad }).read));
  }
  await assert.rejects(loadDeployment(config, fixture({ [definition]: text.replace('workflows/demo/prompt.md, workflows/demo/binding.ts', 'workflows/demo/leaf, workflows/demo/leaf/child, workflows/demo/binding.ts'), [root + 'leaf']: 'leaf', [root + 'leaf/child']: 'child' }).read), /Ambiguous/);
  await assert.rejects(loadDeployment(config, fixture({ [root + 'prompt.md']: undefined }).read), /Missing/);
  await assert.rejects(loadDeployment(config, fixture({ [root + 'prompt.md']: 'é'.repeat(64001) }).read), /size/);
  await assert.rejects(loadDeployment(config, fixture({ [root + 'prompt.md']: '\0' }).read), /Binary/);
  const many = Array.from({ length: 18 }, (_, i) => root + i + '.md');
  const oversized = Object.fromEntries(many.map(p => [p, 'x'.repeat(127999)]));
  await assert.rejects(loadDeployment(config, fixture({ ...oversized, [definition]: text.replace('workflows/demo/prompt.md, workflows/demo/binding.ts', [...many, root + 'binding.ts'].join(', ')) }).read), /size/);
});
test('transport must return the exact regular-file pin', async () => {
  for (const override of [{ commit: 'd'.repeat(40) }, { repository: 'other/repo' }, { path: 'wrong' }, { type: 'symlink' }]) {
    await assert.rejects(loadDeployment(config, async request => {
      const { maxBytes: _, ...identity } = request;
      return { ...identity, type: 'file', text: '[]', ...override };
    }));
  }
});
test('deployment loader bundles for browser/workerd without Node or external imports', async () => {
  const result = await build({ entryPoints: ['src/deployment.ts'], bundle: true, write: false, platform: 'browser', conditions: ['browser', 'workerd'], format: 'esm', target: 'es2022', metafile: true });
  assert(Object.values(result.metafile!.outputs).every(output => output.imports.length === 0));
});
