import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { provisionPreviewWorkspace, type PreviewProvisionInput } from './preview-provision.js';

const exec = promisify(execFile);
const tools = { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8' };
const gitEnv = { ...tools, HOME: '/nonexistent-preview-provision', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@localhost', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@localhost' };
const git = async (cwd: string, ...args: string[]) => (await exec('/usr/bin/git', args, { cwd, env: gitEnv })).stdout.trim();

async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await mkdtemp(join(tmpdir(), 'preview-provision-'));

  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'source');
  const runsRoot = join(root, 'runs');

  await mkdir(source);
  await mkdir(runsRoot, { mode: 0o700 });
  await git(source, 'init', '-b', 'product');
  await writeFile(join(source, 'answer.txt'), 'base\n');
  await writeFile(join(source, '.gitignore'), 'node_modules/\n');
  await git(source, 'add', '.');
  await git(source, 'commit', '-m', 'base');
  const base = await git(source, 'rev-parse', 'HEAD');
  const input: PreviewProvisionInput = { runId: 'fixture', source, runsRoot, base, repo: 'local/example', tools,
    checks: [{ program: process.execPath, args: ['-e', "if(require('node:fs').readFileSync('answer.txt','utf8')!=='42\\n')process.exit(1)"] }],
    verifyReview: async () => true, localCredentialFree: true };

  return { root, source, base, input };
}

test('private isolated worktree delivers to staging only; dependency tooling stays outside clean checkout', async t => {
  const f = await fixture(t);
  const checkScript = join(f.root, 'trusted-check.cjs');

  await writeFile(checkScript, "const fs=require('node:fs'); if(fs.readFileSync('answer.txt','utf8')!=='42\\n')process.exit(1); fs.writeFileSync(process.env.HOME+'/executed','yes');");
  f.input.checks = [{ program: process.execPath, args: [checkScript] }];
  const provisioned = await provisionPreviewWorkspace(f.input);
  const work = await provisioned.workspace.prepare({ runId: 'fixture', workspace: provisioned.cwd, task: 'Answer' });

  assert.equal((await stat(provisioned.root)).mode & 0o777, 0o700);
  assert.equal(await git(provisioned.cwd, 'remote'), '');
  assert.equal(await git(provisioned.cwd, 'status', '--porcelain', '--ignored'), '');
  await writeFile(join(provisioned.cwd, 'answer.txt'), '42\n');
  // Exactly the returned native implementer launch; no fixture identity env.
  await exec('/usr/bin/git', ['add', '.'], provisioned.launches.implementer);
  await exec('/usr/bin/git', ['commit', '-m', 'answer'], provisioned.launches.implementer);
  const tip = await git(provisioned.cwd, 'rev-parse', 'HEAD');

  assert.equal(await git(provisioned.cwd, 'show', '-s', '--format=%an <%ae>|%cn <%ce>', tip),
    'Preview Implementer <preview-implementer@localhost>|Preview Implementer <preview-implementer@localhost>');
  const candidate = await provisioned.workspace.candidate(work, { taskId: 'fixture', changes: [{ repo: 'local/example', base: f.base, commits: [tip] }] });
  const check = await provisioned.workspace.check(candidate);

  assert.equal(check.ok, true);
  assert.equal(await readFile(join(provisioned.root, 'host', 'checks', 'executed'), 'utf8'), 'yes');
  await provisioned.workspace.integrate(candidate, check, { decision: 'approve', commit: candidate.commit, feedback: 'fixture authority' });
  assert.equal(await git(provisioned.cwd, 'rev-parse', provisioned.destination), candidate.commit);
  assert.equal(await git(f.source, 'rev-parse', 'product'), f.base);
  assert.equal(await readFile(join(f.source, 'answer.txt'), 'utf8'), 'base\n');
  assert.equal(await git(f.source, 'for-each-ref', '--format=%(refname)', 'refs/heads/preview-staging'), '');
  assert.equal(await git(provisioned.cwd, 'status', '--porcelain', '--ignored'), '');
  await assert.rejects(provisionPreviewWorkspace(f.input), /EEXIST/);
});

test('real child roles and checks receive only explicit allowlisted environments with separate private homes', async t => {
  const f = await fixture(t);

  // A unique synthetic ambient field avoids reading any real credential value.
  process.env.PREVIEW_TEST_SYNTHETIC_AMBIENT = 'synthetic-parent-only';
  t.after(async () => { delete process.env.PREVIEW_TEST_SYNTHETIC_AMBIENT; });
  const expected = ['HOME', 'LANG', 'PATH', 'TMPDIR', 'XDG_CONFIG_HOME'].sort();
  const script = "const assert=require('node:assert/strict'); assert.deepEqual(Object.keys(process.env).sort()," + JSON.stringify(expected) + "); require('node:fs').writeFileSync(process.env.HOME+'/child-proof','synthetic-placeholder');";

  f.input.checks = [{ program: process.execPath, args: ['-e', script] }];
  const p = await provisionPreviewWorkspace(f.input);

  assert.notEqual(p.launches.implementer.env.HOME, p.launches.reviewer.env.HOME);

  for (const launch of Object.values(p.launches)) {
    await exec(process.execPath, ['-e', script], launch);
    assert.equal(await readFile(join(launch.env.HOME, 'child-proof'), 'utf8'), 'synthetic-placeholder');
    assert.equal(launch.cwd, p.cwd);
  }

  const work = await p.workspace.prepare({ runId: 'fixture', workspace: p.cwd, task: 'Change' });

  await writeFile(join(p.cwd, 'answer.txt'), '42\n');
  await exec('/usr/bin/git', ['add', '.'], p.launches.implementer);
  await exec('/usr/bin/git', ['commit', '-m', 'answer'], p.launches.implementer);
  const tip = await git(p.cwd, 'rev-parse', 'HEAD');
  const candidate = await p.workspace.candidate(work, { taskId: 'fixture', changes: [{ repo: 'local/example', base: f.base, commits: [tip] }] });

  assert.equal((await p.workspace.check(candidate)).ok, true);
  assert.equal(await readFile(join(p.root, 'host', 'checks', 'child-proof'), 'utf8'), 'synthetic-placeholder');
  assert.deepEqual(Object.keys(p.pin).sort(), ['base', 'cwd', 'destination', 'repo', 'runId']);
  assert.equal(JSON.stringify(p.pin).includes('synthetic-parent-only'), false);
});

for (const mismatch of ['runId', 'cwd']) {
  test(`provisioned ${mismatch} mismatch stops preparation and cannot be retried`, async t => {
    const f = await fixture(t);
    const p = await provisionPreviewWorkspace(f.input);
    const valid = { runId: f.input.runId, workspace: p.cwd, task: 'Change' };

    await assert.rejects(p.workspace.prepare({ ...valid, ...(mismatch === 'runId' ? { runId: 'another-run' } : { workspace: f.source }) }),
      /pin mismatch|Invalid or repeated prepare/);
    await assert.rejects(p.workspace.prepare(valid), /stopped/);
    assert.equal(await git(p.cwd, 'rev-parse', 'HEAD'), f.base);
    assert.equal(await git(p.cwd, 'rev-parse', p.destination), f.base);
    assert.equal(await git(f.source, 'rev-parse', 'product'), f.base);
  });
}

test('coordinated clean HEAD and staging movement cannot replace the immutable provisioning base', async t => {
  const f = await fixture(t);
  const p = await provisionPreviewWorkspace(f.input);
  const originalPin = { ...p.pin };

  await writeFile(join(p.cwd, 'answer.txt'), 'unexpected pre-prepare change\n');
  await exec('/usr/bin/git', ['add', '.'], p.launches.implementer);
  await exec('/usr/bin/git', ['commit', '-m', 'unexpected'], p.launches.implementer);
  const moved = await git(p.cwd, 'rev-parse', 'HEAD');

  await git(p.cwd, 'update-ref', p.destination, moved, f.base);
  assert.notEqual(moved, f.base);
  assert.equal(await git(p.cwd, 'status', '--porcelain', '--ignored'), '');
  // Mutating the returned informational pin must not mutate the internal pin.
  p.pin.base = moved;
  await assert.rejects(p.workspace.prepare({ runId: 'fixture', workspace: p.cwd, task: 'Change' }), /base pin mismatch/);
  await assert.rejects(p.workspace.prepare({ runId: 'fixture', workspace: p.cwd, task: 'Change' }), /stopped/);
  assert.equal(originalPin.base, f.base);
  assert.equal(await git(p.cwd, 'rev-parse', 'HEAD'), moved);
  assert.equal(await git(p.cwd, 'rev-parse', p.destination), moved);
  assert.equal(await git(f.source, 'rev-parse', 'product'), f.base);
});

test('ignored dependency artifacts are still rejected, never silently exempted', async t => {
  const f = await fixture(t);
  const p = await provisionPreviewWorkspace(f.input);

  await mkdir(join(p.cwd, 'node_modules'));
  await writeFile(join(p.cwd, 'node_modules', 'artifact'), 'fixture');
  await assert.rejects(p.workspace.prepare({ runId: 'fixture', workspace: p.cwd, task: 'Change' }), /Dirty/);
  assert.equal(await git(f.source, 'rev-parse', 'product'), f.base);
});

test('existing staging destination is not reused even when it has the same SHA', async t => {
  const f = await fixture(t);

  await git(f.source, 'branch', 'preview-staging/fixture', f.base);
  await assert.rejects(provisionPreviewWorkspace(f.input), /provisioning failed/);
  assert.equal(await git(f.source, 'rev-parse', 'preview-staging/fixture'), f.base);
  assert.equal(await git(f.source, 'rev-parse', 'product'), f.base);
});

test('provider, Git, R2, proxy and injection environment keys cannot enter role/check provisioning', async t => {
  const f = await fixture(t);

  for (const key of ['ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'R2_ACCESS_KEY_ID', 'VARLOCK_PROXY_TOKEN', 'NODE_OPTIONS', 'HOME']) {
    await assert.rejects(provisionPreviewWorkspace({ ...f.input, tools: { ...tools, [key]: 'synthetic-rejected' } }), /not allowlisted/);
  }

  assert.equal(await git(f.source, 'rev-parse', 'product'), f.base);
});
