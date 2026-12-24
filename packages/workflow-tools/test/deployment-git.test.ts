import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gitDeploymentTransport } from '../src/deployment-git.ts';
import { loadDeployment } from '../src/deployment.ts';

const parent = `schema_version: '1.0'
workflow: {id: tree-parent, name: Tree Parent, version: 0.0.1}
inputs:
  greeting: {type: string, required: true}
outputs:
  reply: {value: '{{ steps.a-completely-authored-label.output.reply }}'}
steps:
  - id: a-completely-authored-label
    type: workflow
    workflow: tree-child
    input:
      message: '{{ inputs.greeting }}'
  - id: assert-explicit-child-interface
    type: shell
    strict: true
    env:
      CHILD_REPLY: '{{ steps.a-completely-authored-label.output.reply }}'
    run: 'printf "%s" "$CHILD_REPLY" > received.txt'
`;
const child = `schema_version: '1.0'
workflow: {id: tree-child, name: Tree Child, version: 0.0.1}
inputs:
  message: {type: string, required: true}
outputs:
  reply: {value: '{{ steps.neither-role-nor-host-operation.output.data.reply }}'}
steps:
  - id: neither-role-nor-host-operation
    type: shell
    strict: true
    output_format: json
    env:
      MESSAGE: '{{ inputs.message }}'
    run: 'node "$SPECKIT_WORKFLOW_DIR/scripts/answer.cjs"'
`;

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'deployment-git-'));
  const repo = join(root, 'repo');

  await mkdir(repo);
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();

  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  const files = {
    'catalog.json': JSON.stringify([{ path: 'packages/parent/workflow.yml' }, { path: 'packages/child/workflow.yml' }]),
    'packages/parent/workflow.yml': parent,
    'packages/child/workflow.yml': child,
    'packages/child/settings.yaml': 'suffix: pinned-companion\n',
    'packages/child/scripts/answer.cjs': `const fs = require('node:fs'); const path = require('node:path');
const resource = fs.readFileSync(path.join(__dirname, '../settings.yaml'), 'utf8').trim().split(': ')[1];
console.log(JSON.stringify({reply: process.env.MESSAGE + ':' + resource}));\n`,
  };

  for (const [file, text] of Object.entries(files)) { await mkdir(dirname(join(repo, file)), { recursive: true }); await writeFile(join(repo, file), text); }

  git('add', '.'); git('commit', '-qm', 'Pinned native packages');
  const commit = git('rev-parse', 'HEAD');
  const config = { deployment: { repository: 'fixture/packages', commit, path: 'catalog.json' },
    runtime: { repository: 'fixture/runtime', commit: 'b'.repeat(40), path: 'release.json' },
    sources: [{ repo: 'source', repository: 'fixture/packages', commit: 'c'.repeat(40) }], supportedCapabilities: [] };
  const transport = gitDeploymentTransport(repo, 'fixture/packages', AbortSignal.timeout(30000));

  return { root, repo, files, git, commit, config, transport };
}

test('actual Git transport uses complete pinned trees and exact untrimmed blobs, not dirty/untracked bytes', async () => {
  const f = await fixture();

  try {
    await writeFile(join(f.repo, 'packages/child/settings.yaml'), 'suffix: DIRTY\n');
    await writeFile(join(f.repo, 'packages/child/untracked.yaml'), 'untracked: true');
    const result = await loadDeployment(f.config, f.transport);

    assert.equal(result.closure.length, Object.keys(f.files).length);
    for (const file of result.closure) assert.equal(file.text, f.files[file.pin.path as keyof typeof f.files]);
    assert.deepEqual(result.provenance, { deployment: f.config.deployment, runtime: f.config.runtime, sources: f.config.sources });
    await assert.rejects(f.transport.list({ ...f.config.deployment, path: 'missing', maxEntries: 256 }));
    await assert.rejects(f.transport.list({ ...f.config.deployment, path: 'packages/child/workflow.yml', maxEntries: 256 }), /tree/);
    await assert.rejects(f.transport.list({ ...f.config.deployment, repository: 'wrong/repo', path: 'packages/child', maxEntries: 256 }), /repository mismatch/);
    await assert.rejects(f.transport.list({ ...f.config.deployment, commit: 'f'.repeat(40), path: 'packages/child', maxEntries: 256 }));
    await assert.rejects(f.transport.list({ ...f.config.deployment, path: 'packages/child', maxEntries: 1 }), /count/);
    await assert.rejects(f.transport.read({ ...f.config.deployment, path: 'packages/child/settings.yaml', maxBytes: 2 }));
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('both Git transport entry points require an exact commit before catalog/package materialization', async () => {
  const f = await fixture();

  try {
    f.git('tag', '-a', 'annotated', '-m', 'Annotated fixture tag');
    const objects = {
      tree: f.git('rev-parse', 'HEAD^{tree}'), tag: f.git('rev-parse', 'annotated'),
      blob: f.git('rev-parse', 'HEAD:catalog.json'), missing: 'f'.repeat(40),
    };

    assert.equal((await f.transport.read({ ...f.config.deployment, maxBytes: 128000 }) as { text: string }).text, f.files['catalog.json']);
    assert((await f.transport.list({ ...f.config.deployment, path: 'packages/child', maxEntries: 256 }) as { entries: unknown[] }).entries.length > 0);

    for (const [kind, commit] of Object.entries(objects)) {
      const expected = kind === 'missing' ? /Command failed/ : /must identify a commit object/;

      // No rejected entry point can return bytes or inventory for materialization.
      await assert.rejects(f.transport.read({ ...f.config.deployment, commit, maxBytes: 128000 }), expected, kind);
      await assert.rejects(f.transport.list({ ...f.config.deployment, commit, path: 'packages/child', maxEntries: 256 }), expected, kind);
      // Invalid objects are rejected even when the requested path is absent: object check comes first.
      await assert.rejects(f.transport.read({ ...f.config.deployment, commit, path: 'absent', maxBytes: 128000 }), expected, kind);
      await assert.rejects(f.transport.list({ ...f.config.deployment, commit, path: 'absent', maxEntries: 256 }), expected, kind);
      let catalogs = 0, listings = 0;

      await assert.rejects(loadDeployment({ ...f.config, deployment: { ...f.config.deployment, commit } }, {
        read: async request => { const blob = await f.transport.read(request);

          catalogs++;

          return blob; },
        list: async request => { listings++;

          return f.transport.list(request); },
      }), expected, kind);
      assert.equal(catalogs, 0, 'no catalog body returned');
      assert.equal(listings, 0, 'catalog refusal prevents package access');
    }
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('actual Git symlinks and submodules are refused before any package blob fetch', async () => {
  for (const kind of ['symlink', 'submodule']) {
    const f = await fixture();

    try {
      if (kind === 'symlink') { await symlink('settings.yaml', join(f.repo, 'packages/child/link')); f.git('add', '.'); }
      else f.git('update-index', '--add', '--cacheinfo', `160000,${f.commit},packages/child/submodule`);

      f.git('commit', '-qm', kind);
      f.config.deployment.commit = f.git('rev-parse', 'HEAD');
      const reads: string[] = [];

      await assert.rejects(loadDeployment(f.config, { list: f.transport.list, read: async request => { reads.push(request.path);

          return f.transport.read(request); } }));
      assert.deepEqual(reads, ['catalog.json']);
    } finally { await rm(f.root, { recursive: true, force: true }); }
  }
});

// Explicit opt-in uses the existing pinned CLI; no download, provider, Docker or inference.
test('pinned native installed-ID parent calls child with scalar IO and package-relative companion', { skip: !process.env.SPECKIT_CLI, timeout: 60000 }, async () => {
  const f = await fixture();

  try {
    await writeFile(join(f.repo, 'packages/child/settings.yaml'), 'suffix: DIRTY\n');
    await writeFile(join(f.repo, 'packages/child/untracked.yaml'), 'not admitted');
    const loaded = await loadDeployment(f.config, f.transport);
    const materialized = join(f.root, 'materialized'), project = join(f.root, 'project'), home = join(f.root, 'home');

    await mkdir(join(project, '.specify/workflows'), { recursive: true }); await mkdir(home);

    for (const resource of loaded.closure) {
      const target = join(materialized, resource.pin.path);

      await mkdir(dirname(target), { recursive: true }); await writeFile(target, resource.text);
      assert.equal(await readFile(target, 'utf8'), f.files[resource.pin.path as keyof typeof f.files]);
    }

    const cli = (...args: string[]) => execFileSync(process.env.SPECKIT_CLI!, args, { cwd: project,
      env: { ...process.env, HOME: home, NO_COLOR: '1' }, encoding: 'utf8', timeout: 20000, maxBuffer: 1_000_000 });

    for (const id of ['child', 'parent']) cli('workflow', 'add', join(materialized, 'packages', id), '--dev');
    const outcome = JSON.parse(cli('workflow', 'run', 'tree-parent', '--input', 'greeting=explicit-scalar', '--json'));

    assert.equal(outcome.status, 'completed', JSON.stringify(outcome));
    // Observe a native parent's consumption of the declared child output, not private engine fields.
    assert.equal(await readFile(join(project, 'received.txt'), 'utf8'), 'explicit-scalar:pinned-companion');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
