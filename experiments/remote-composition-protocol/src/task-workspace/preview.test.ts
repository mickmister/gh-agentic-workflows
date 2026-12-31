import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPreviewWorkspace, type PreviewCommand, type Review } from './preview.js';

const exec = promisify(execFile);
const env = { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' };

async function fixture(t: { after: (cleanup: () => Promise<void>) => void }, checks?: PreviewCommand[], initiallySymbolic = false) {
  const root = await mkdtemp(join(tmpdir(), 'preview-git-'));

  t.after(() => rm(root, { recursive: true, force: true }));
  const git = async (...args: string[]) => (await exec('/usr/bin/git', args, { cwd: root,
    env: { ...env, HOME: '/nonexistent-preview-test', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@localhost', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@localhost' } })).stdout.trim();

  await git('init', '-b', 'destination');
  await writeFile(join(root, 'answer.txt'), 'base\n');
  await git('add', '.');
  await git('commit', '-m', 'base');
  const base = await git('rev-parse', 'HEAD');

  await git('checkout', '-b', 'worker');
  const approvals = new Set<string>();
  let reviewEffect: (() => Promise<void>) | undefined;
  const workspace = createPreviewWorkspace({ cwd: root, repo: 'local/example', destination: 'refs/heads/destination', env,
    checks: checks ?? [{ program: process.execPath, args: ['-e', "const fs = require('node:fs'); if (fs.readFileSync('answer.txt', 'utf8') !== '42\\n') process.exit(1)"] }],
    localCredentialFree: true, verifyReview: async (candidate, review) => {
      await reviewEffect?.();

      return approvals.has(candidate.commit) && review.feedback === 'independently reviewed';
    } });

  if (initiallySymbolic) {
    await git('branch', 'protected', base);
    await git('symbolic-ref', 'refs/heads/destination', 'refs/heads/protected');
    await assert.rejects(workspace.prepare({ runId: 'run', workspace: root, task: 'Return the correct answer' }), /direct branch ref/);
    assert.equal(await git('symbolic-ref', 'refs/heads/destination'), 'refs/heads/protected');
    assert.equal(await git('rev-parse', 'protected'), base);
    assert.equal(await git('rev-parse', 'worker'), base);
  }

  const work = initiallySymbolic ? { runId: 'run', cwd: root, repo: 'local/example', base } :
    await workspace.prepare({ runId: 'run', workspace: root, task: 'Return the correct answer' });
  const commits: string[] = [];

  const commit = async (text: string) => {
    await writeFile(join(root, 'answer.txt'), text);
    await git('add', '.');
    await git('commit', '-m', 'worker edit');
    commits.push(await git('rev-parse', 'HEAD'));
  };

  const candidate = () => workspace.candidate(work, { taskId: 'run', changes: [{ repo: 'local/example', base, commits: [...commits] }] });

  const approve = (sha: string): Review => {
    approvals.add(sha);

    return { decision: 'approve', commit: sha, feedback: 'independently reviewed' };
  };

  return { root, git, base, workspace, work, commit, candidate, approve, commits,
    onReview: (effect: () => Promise<void>) => { reviewEffect = effect; } };
}

test('checks real content, preserves same-session repair series, integrates only a single squash', async t => {
  const f = await fixture(t);

  await f.commit('41\n');
  const first = await f.candidate();
  const failed = await f.workspace.check(first);

  assert.equal(failed.ok, false);
  await f.commit('42\n');
  const repaired = await f.candidate();
  const checked = await f.workspace.check(repaired);

  assert.equal(checked.ok, true);
  assert.deepEqual(repaired.changes.changes[0].commits, f.commits);
  assert.equal(await f.git('rev-parse', 'destination'), f.base);
  assert.deepEqual(await f.workspace.integrate(repaired, checked, f.approve(repaired.commit)), { commit: repaired.commit });
  assert.equal(await f.git('rev-list', '--count', `${f.base}..destination`), '1');
  assert.equal(await f.git('show', 'destination:answer.txt'), '42');
  assert.equal(await f.git('rev-parse', 'destination^{tree}'), await f.git('rev-parse', 'HEAD^{tree}'));
  assert.equal(await readFile(join(f.root, 'answer.txt'), 'utf8'), '42\n');
  await assert.rejects(f.workspace.integrate(repaired, checked, f.approve(repaired.commit)), /stopped/);
});

test('check that mutates the tree fails closed and cannot be replayed', async t => {
  const f = await fixture(t, [{ program: process.execPath, args: ['-e', "require('node:fs').writeFileSync('answer.txt', 'tampered')"] }]);

  await f.commit('42\n');
  const candidate = await f.candidate();

  await assert.rejects(f.workspace.check(candidate), /Dirty/);
  assert.equal(await f.git('rev-parse', 'destination'), f.base);
  await assert.rejects(f.workspace.check(candidate), /stopped/);
});

test('stale approval for an earlier candidate cannot approve a repaired candidate', async t => {
  const f = await fixture(t);

  await f.commit('41\n');
  const old = await f.candidate();
  const review = f.approve(old.commit);

  await f.commit('42\n');
  const repaired = await f.candidate();
  const check = await f.workspace.check(repaired);

  await assert.rejects(f.workspace.integrate(repaired, check, review), /stale review/);
  assert.equal(await f.git('rev-parse', 'destination'), f.base);
});

test('destination movement after checks is not overwritten', async t => {
  const f = await fixture(t);

  await f.commit('42\n');
  const candidate = await f.candidate();
  const check = await f.workspace.check(candidate);

  await f.git('update-ref', 'refs/heads/destination', f.commits[0], f.base);
  await assert.rejects(f.workspace.integrate(candidate, check, f.approve(candidate.commit)), /Destination moved/);
  assert.equal(await f.git('rev-parse', 'destination'), f.commits[0]);
});

test('revalidates mutation while independent review authority is consulted', async t => {
  const f = await fixture(t);

  await f.commit('42\n');
  const candidate = await f.candidate();
  const check = await f.workspace.check(candidate);

  f.onReview(() => writeFile(join(f.root, 'answer.txt'), 'changed during review'));
  await assert.rejects(f.workspace.integrate(candidate, check, f.approve(candidate.commit)), /Dirty/);
  assert.equal(await f.git('rev-parse', 'destination'), f.base);
});

test('same-tree history rewriting cannot replace an already submitted repair series', async t => {
  const f = await fixture(t);

  await f.commit('42\n');
  await f.candidate();
  await f.git('commit', '--amend', '-m', 'rewritten');
  const rewritten = await f.git('rev-parse', 'HEAD');

  await assert.rejects(f.workspace.candidate(f.work, { taskId: 'run', changes: [{ repo: 'local/example', base: f.base, commits: [rewritten] }] }), /preserve/);
  assert.equal(await f.git('rev-parse', 'destination'), f.base);
});

test('full ordered series cannot omit an earlier worker commit', async t => {
  const f = await fixture(t);

  await f.commit('41\n');
  await f.commit('42\n');
  await assert.rejects(f.workspace.candidate(f.work, { taskId: 'run', changes: [{ repo: 'local/example', base: f.base, commits: [f.commits[1]] }] }), /do not match/);
  assert.equal(await f.git('rev-parse', 'destination'), f.base);
});

test('unverified successful check cannot authorize integration', async t => {
  const f = await fixture(t);

  await f.commit('42\n');
  const candidate = await f.candidate();

  await assert.rejects(f.workspace.integrate(candidate, { ok: true, commit: candidate.commit, summary: 'Trusted host checks passed' }, f.approve(candidate.commit)), /Unverified check/);
  assert.equal(await f.git('rev-parse', 'destination'), f.base);
});

test('review must pass independent host authority, not just name the SHA', async t => {
  const f = await fixture(t);

  await f.commit('42\n');
  const candidate = await f.candidate();
  const check = await f.workspace.check(candidate);

  await assert.rejects(f.workspace.integrate(candidate, check, { decision: 'approve', commit: candidate.commit, feedback: 'independently reviewed' }), /Unverified/);
  assert.equal(await f.git('rev-parse', 'destination'), f.base);
});

test('HEAD drift with identical tree still invalidates checked candidate', async t => {
  const f = await fixture(t);

  await f.commit('42\n');
  const candidate = await f.candidate();
  const check = await f.workspace.check(candidate);

  await f.git('commit', '--allow-empty', '-m', 'unexpected');
  await assert.rejects(f.workspace.integrate(candidate, check, f.approve(candidate.commit)), /HEAD drift/);
  assert.equal(await f.git('rev-parse', 'destination'), f.base);
});

test('initially symbolic destination is rejected without moving its target or worker', async t => {
  await fixture(t, undefined, true);
});

for (const duringReview of [false, true]) {
  test(`same-SHA symbolic destination substitution ${duringReview ? 'during review' : 'after checks'} moves no ref`, async t => {
    const f = await fixture(t);

    await f.git('branch', 'protected', f.base);
    await f.git('worktree', 'add', join(f.root, '..', `${f.root.split('/').pop()}-protected`), 'protected');
    const other = join(f.root, '..', `${f.root.split('/').pop()}-protected`);

    t.after(() => rm(other, { recursive: true, force: true }));
    await f.commit('42\n');
    const candidate = await f.candidate();
    const check = await f.workspace.check(candidate);

    const substitute = async () => { await f.git('symbolic-ref', 'refs/heads/destination', 'refs/heads/protected'); };

    if (duringReview) f.onReview(substitute);
    else await substitute();

    await assert.rejects(f.workspace.integrate(candidate, check, f.approve(candidate.commit)), /direct branch ref/);
    assert.equal(await f.git('symbolic-ref', 'refs/heads/destination'), 'refs/heads/protected');
    assert.equal(await f.git('rev-parse', 'protected'), f.base);
    assert.equal(await f.git('rev-parse', 'worker'), f.commits[0]);
    assert.equal(await readFile(join(other, 'answer.txt'), 'utf8'), 'base\n');
  });
}

test('publication lock contention leaves all refs unchanged and stops replay', async t => {
  const f = await fixture(t);

  await f.commit('42\n');
  const candidate = await f.candidate();
  const check = await f.workspace.check(candidate);

  f.onReview(() => writeFile(join(f.root, '.git', 'refs', 'heads', 'destination.lock'), 'host-owned lock'));
  await assert.rejects(f.workspace.integrate(candidate, check, f.approve(candidate.commit)), /publication failed/);
  assert.equal(await f.git('rev-parse', 'destination'), f.base);
  assert.equal(await f.git('rev-parse', 'worker'), f.commits[0]);
  await assert.rejects(f.workspace.integrate(candidate, check, f.approve(candidate.commit)), /stopped/);
});

for (const failure of ['missing executable', 'signal termination']) {
  test(`${failure} stops the instance instead of returning a repairable check`, async t => {
    const f = await fixture(t, [failure === 'missing executable'
      ? { program: '/nonexistent-preview-check', args: [] }
      : { program: process.execPath, args: ['-e', "process.kill(process.pid, 'SIGTERM')"] }]);

    await f.commit('42\n');
    const candidate = await f.candidate();

    await assert.rejects(f.workspace.check(candidate), /launch failed|interrupted/);
    await assert.rejects(f.workspace.check(candidate), /stopped/);
    await assert.rejects(f.candidate(), /stopped/);
    assert.equal(await f.git('rev-parse', 'destination'), f.base);
    assert.equal(await f.git('rev-parse', 'worker'), f.commits[0]);
  });
}

test('successful verbose check output is discarded without a buffer-size failure', async t => {
  const f = await fixture(t, [{ program: process.execPath, args: ['-e',
    "const fs = require('node:fs'); const chunk = Buffer.alloc(1024 * 1024, 120); for (let i = 0; i < 12; i++) { fs.writeSync(1, chunk); fs.writeSync(2, chunk); }"] }]);

  await f.commit('42\n');
  const candidate = await f.candidate();
  const check = await f.workspace.check(candidate);

  assert.equal(check.ok, true);
  await f.workspace.integrate(candidate, check, f.approve(candidate.commit));
  assert.equal(await f.git('rev-parse', 'destination'), candidate.commit);
  assert.equal(await f.git('rev-parse', 'worker'), f.commits[0]);
});

test('missing wiring and credential-like environment are rejected before execution', () => {
  assert.throws(() => createPreviewWorkspace(undefined as never), /Missing trusted/);
  assert.throws(() => createPreviewWorkspace({ cwd: '/tmp', repo: 'local/example', destination: 'refs/heads/main',
    checks: [{ program: process.execPath, args: [] }], env: { PATH: '/usr/bin', ANTHROPIC_API_KEY: 'synthetic-not-a-secret' },
    verifyReview: async () => true, localCredentialFree: true }), /not allowlisted/);
});
