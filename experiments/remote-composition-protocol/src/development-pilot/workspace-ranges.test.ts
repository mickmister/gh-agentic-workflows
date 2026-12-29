import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertCandidate, assertSameRanges, rangesSchema, resolveWorkspace, workspaceSource, type RangeCommand } from './workspace-ranges.js';

const a = 'a'.repeat(40);
const b = 'b'.repeat(40);
const c = 'c'.repeat(40);
const start = [{ repo: 'owner/one', branch: 'main', base: a, head: a }, { repo: 'owner/two', branch: 'feature/x', base: b, head: b }];

function inspect(workspace = 'topic', url = 'git@github.com:owner/one.git', ref = 'refs/heads/feature/x') {
  return JSON.stringify({ workspace, workspace_ref: 'ws-123', manifest: { schema_version: 1, workspace,
    repositories: [{ branch: ref, remotes: [{ name: 'origin', url }] }] } });
}

test('explicit full SHA ranges need neither nugs nor Git; base defaults to head', async () => {
  const never: RangeCommand = async () => { throw Error('No commands expected'); };

  assert.deepEqual(await resolveWorkspace({ repositories: [{ repo: 'owner/one', branch: 'main', base: a, head: b }] }, never), [{ repo: 'owner/one', branch: 'main', base: a, head: b }]);
  assert.deepEqual(await resolveWorkspace({ repositories: [{ repo: 'owner/one', branch: 'main', head: b }] }, never), [{ repo: 'owner/one', branch: 'main', base: b, head: b }]);
});

test('omitted head pins exact origin branch with argv and no shell; supplied base retained', async () => {
  const calls: unknown[] = [];

  const run: RangeCommand = async (program, args) => {
    calls.push([program, args]);

    return `${b}\trefs/heads/feature/x\n`;
  };

  assert.deepEqual(await resolveWorkspace({ repositories: [{ repo: 'owner/one', branch: 'feature/x', base: a }] }, run), [{ repo: 'owner/one', branch: 'feature/x', base: a, head: b }]);
  assert.deepEqual(calls, [['git', ['-c', 'credential.helper=', 'ls-remote', '--exit-code', '--refs', '--', 'https://github.com/owner/one.git', 'refs/heads/feature/x']]]);
});

test('published nugs inspect resolves handle, GitHub URL variants, and manifest branch refs', async () => {
  for (const url of ['https://github.com/owner/one.git', 'git@github.com:owner/one.git', 'ssh://git@github.com/owner/one.git', 'https://github.com/owner/one']) {
    const calls: unknown[] = [];

    const run: RangeCommand = async (program, args) => {
      calls.push([program, args]);

      return program === 'nugs' ? inspect('topic', url) : `${a}\trefs/heads/feature/x\n`;
    };

    assert.deepEqual(await resolveWorkspace({ workspaceId: 'topic' }, run), [{ repo: 'owner/one', branch: 'feature/x', base: a, head: a }]);
    assert.deepEqual(calls[0], ['nugs', ['workspace', 'inspect', '--workspace', 'topic']]);
  }
});

test('ws reference maps via workspace.list and verifies returned opaque identity', async () => {
  const calls: unknown[] = [];

  const run: RangeCommand = async (program, args) => {
    calls.push([program, args]);

    if (args[1] === 'list') return JSON.stringify({ workspaces: [{ workspace_ref: 'ws-123', workspace: 'topic' }] });

    return program === 'nugs' ? inspect() : `${a}\trefs/heads/feature/x\n`;
  };

  assert.equal((await resolveWorkspace({ workspaceId: 'ws-123' }, run))[0].head, a);
  assert.deepEqual(calls.slice(0, 2), [['nugs', ['workspace', 'list']], ['nugs', ['workspace', 'inspect', '--workspace', 'topic']]]);
  await assert.rejects(resolveWorkspace({ workspaceId: 'ws-missing' }, run), /Unknown or ambiguous/);
  await assert.rejects(resolveWorkspace({ workspaceId: 'ws-123' }, async (program, args) => args[1] === 'list' ? JSON.stringify({ workspaces: [{ workspace_ref: 'ws-123', workspace: 'topic' }] }) : inspect().replace('ws-123', 'ws-other')), /identity/);
  await assert.rejects(resolveWorkspace({ workspaceId: 'topic' }, async () => inspect('other')), /identity/);
});

test('reject unsafe source, duplicate repositories, malformed/mismatched/multiple remote tips', async () => {
  for (const branch of ['--upload-pack=x', 'main;id', 'refs/heads/main', 'a..b', 'a//b', 'a.lock', '.hidden', 'main@{1}', 'a/../b', 'a/', 'main*']) {
    assert.equal(workspaceSource.safeParse({ repositories: [{ repo: 'owner/one', branch }] }).success, false, branch);
  }

  assert.equal(workspaceSource.safeParse({ workspaceId: '--help' }).success, false);
  assert.equal(workspaceSource.safeParse({ repositories: [] }).success, false);
  assert.equal(workspaceSource.safeParse({ repositories: [{ repo: 'https://github.com/o/r', branch: 'main' }] }).success, false);
  assert.equal(workspaceSource.safeParse({ repositories: [{ repo: 'o/r', branch: 'main', head: 'abc123' }] }).success, false);
  assert.equal(workspaceSource.safeParse({ workspaceId: 'topic', repositories: start }).success, false);
  await assert.rejects(resolveWorkspace({ repositories: [start[0], { ...start[0], repo: 'OWNER/one' }] }, async () => { throw Error('must validate before lookup'); }), /Duplicate/);

  for (const output of ['', `${a}\trefs/heads/other\n`, `short\trefs/heads/main\n`, `${a}\trefs/heads/main\n${b}\trefs/heads/main\n`]) {
    await assert.rejects(resolveWorkspace({ repositories: [{ repo: 'owner/one', branch: 'main' }] }, async () => output));
  }
});

test('reject unsafe origins, missing origin, errors, detached manifest refs and ambiguous handles', async () => {
  for (const url of ['https://token@github.com/o/r.git', 'https://evil.test/o/r', 'file:///tmp/repo', 'https://github.com/o/r?token=secret']) {
    await assert.rejects(resolveWorkspace({ workspaceId: 'topic' }, async () => inspect('topic', url)), /Origin/);
  }

  await assert.rejects(resolveWorkspace({ workspaceId: 'topic' }, async () => inspect().replace('"origin"', '"upstream"')), /origin/);
  await assert.rejects(resolveWorkspace({ workspaceId: 'topic' }, async () => inspect('topic', 'https://github.com/o/r', 'HEAD')), /refs\/heads/);
  await assert.rejects(resolveWorkspace({ workspaceId: 'topic' }, async () => JSON.stringify({ ...JSON.parse(inspect()), error: { code: 'unavailable' } })), /inspection failed/);
  await assert.rejects(resolveWorkspace({ workspaceId: 'ws-123' }, async () => JSON.stringify({ workspaces: [{ workspace_ref: 'ws-123', workspace: 'topic' }, { workspace_ref: 'ws-other', workspace: 'topic' }] })), /Ambiguous/);
});

test('range equality ignores order but rejects omissions, extra/duplicate repos and every range mismatch', () => {
  assertSameRanges(start, [...start].reverse());

  for (const changed of ['repo', 'branch', 'base', 'head'] as const) {
    const value = { ...start[0], [changed]: changed === 'repo' ? 'owner/other' : changed === 'branch' ? 'other' : c };

    assert.throws(() => assertSameRanges(start, [value, start[1]]), /match/);
  }

  assert.throws(() => assertSameRanges(start, [start[0]]), /match/);
  assert.throws(() => assertSameRanges(start, [start[0], start[0]]), /Duplicate/);
  assert.equal(rangesSchema.safeParse([]).success, false);
});

test('candidate preserves full membership branches and bases while requiring at least one changed head', () => {
  assertCandidate(start, [start[1], { ...start[0], head: c }]);
  assert.throws(() => assertCandidate(start, start), /at least one/);
  assert.throws(() => assertCandidate(start, [{ ...start[0], base: c, head: c }, start[1]]), /membership/);
  assert.throws(() => assertCandidate(start, [{ ...start[0], branch: 'other', head: c }, start[1]]), /membership/);
  assert.throws(() => assertCandidate(start, [{ ...start[0], head: c }]), /membership/);
  assert.throws(() => assertCandidate(start, [start[0], start[0]]), /Duplicate/);
});
