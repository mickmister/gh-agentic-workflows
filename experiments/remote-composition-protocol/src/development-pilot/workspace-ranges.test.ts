import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertCandidate, assertSameChanges, changesSchema, resolveWorkspace, workspaceSource, type RangeCommand } from './workspace-ranges.js';

const a = 'a'.repeat(40);
const b = 'b'.repeat(40);
const c = 'c'.repeat(40);
const membership = [{ repo: 'owner/one', branch: 'main' }, { repo: 'owner/two', branch: 'feature/x' }];
const task = { taskId: 'task-123', changes: [{ repo: 'owner/one', base: a, commits: [b, c] }] };

function inspect(workspace = 'topic', url = 'git@github.com:owner/one.git', ref = 'refs/heads/feature/x') {
  return JSON.stringify({ workspace, workspace_ref: 'ws-123', manifest: { schema_version: 1, workspace,
    repositories: [{ branch: ref, remotes: [{ name: 'origin', url }] }] } });
}

test('explicit membership performs no commands and infers no base, head or commits', async () => {
  const never: RangeCommand = async () => { throw Error('No commands expected'); };

  assert.deepEqual(await resolveWorkspace({ repositories: membership }, never), membership);
  assert.equal(workspaceSource.safeParse({ repositories: [{ ...membership[0], head: a }] }).success, false);
  assert.equal(workspaceSource.safeParse({ repositories: [{ ...membership[0], base: a }] }).success, false);
});

test('published nugs handle resolves membership only, accepting GitHub origin URL variants', async () => {
  for (const url of ['https://github.com/owner/one.git', 'git@github.com:owner/one.git', 'ssh://git@github.com/owner/one.git', 'https://github.com/owner/one']) {
    const calls: unknown[] = [];

    const run: RangeCommand = async (program, args) => {
      calls.push([program, args]);

      return inspect('topic', url);
    };

    assert.deepEqual(await resolveWorkspace({ workspaceId: 'topic' }, run), [{ repo: 'owner/one', branch: 'feature/x' }]);
    assert.deepEqual(calls, [['nugs', ['workspace', 'inspect', '--workspace', 'topic']]]);
  }
});

test('ws reference maps through workspace.list and returned workspace identity must match', async () => {
  const calls: unknown[] = [];

  const run: RangeCommand = async (program, args) => {
    calls.push([program, args]);

    return args[1] === 'list' ? JSON.stringify({ workspaces: [{ workspace_ref: 'ws-123', workspace: 'topic' }] }) : inspect();
  };

  assert.deepEqual(await resolveWorkspace({ workspaceId: 'ws-123' }, run), [{ repo: 'owner/one', branch: 'feature/x' }]);
  assert.deepEqual(calls, [['nugs', ['workspace', 'list']], ['nugs', ['workspace', 'inspect', '--workspace', 'topic']]]);
  await assert.rejects(resolveWorkspace({ workspaceId: 'ws-missing' }, run), /Unknown or ambiguous/);
  await assert.rejects(resolveWorkspace({ workspaceId: 'ws-123' }, async (_program, args) => args[1] === 'list' ? JSON.stringify({ workspaces: [{ workspace_ref: 'ws-123', workspace: 'topic' }] }) : inspect().replace('ws-123', 'ws-other')), /identity/);
  await assert.rejects(resolveWorkspace({ workspaceId: 'topic' }, async () => inspect('other')), /identity/);
});

test('reject unsafe identifiers, ambiguous membership, malformed manifests and origins', async () => {
  for (const branch of ['--upload-pack=x', 'main;id', 'refs/heads/main', 'a..b', 'a//b', 'a.lock', '.hidden', 'main@{1}', 'a/../b', 'a/', 'main*']) {
    assert.equal(workspaceSource.safeParse({ repositories: [{ repo: 'owner/one', branch }] }).success, false, branch);
  }

  assert.equal(workspaceSource.safeParse({ workspaceId: '--help' }).success, false);
  assert.equal(workspaceSource.safeParse({ repositories: [] }).success, false);
  assert.equal(workspaceSource.safeParse({ workspaceId: 'topic', repositories: membership }).success, false);
  await assert.rejects(resolveWorkspace({ repositories: [membership[0], { ...membership[0], repo: 'OWNER/one' }] }, async () => { throw Error('must validate before command'); }), /Duplicate/);

  for (const url of ['https://token@github.com/o/r.git', 'https://evil.test/o/r', 'file:///tmp/repo', 'https://github.com/o/r?token=secret']) {
    await assert.rejects(resolveWorkspace({ workspaceId: 'topic' }, async () => inspect('topic', url)), /Origin/);
  }

  await assert.rejects(resolveWorkspace({ workspaceId: 'topic' }, async () => inspect().replace('"origin"', '"upstream"')), /origin/);
  await assert.rejects(resolveWorkspace({ workspaceId: 'topic' }, async () => inspect('topic', 'https://github.com/o/r', 'HEAD')), /refs\/heads/);
  await assert.rejects(resolveWorkspace({ workspaceId: 'topic' }, async () => JSON.stringify({ ...JSON.parse(inspect()), error: { code: 'unavailable' } })), /inspection failed/);
  await assert.rejects(resolveWorkspace({ workspaceId: 'ws-123' }, async () => JSON.stringify({ workspaces: [{ workspace_ref: 'ws-123', workspace: 'topic' }, { workspace_ref: 'ws-other', workspace: 'topic' }] })), /Ambiguous/);
});

test('candidate contains changed repos only, exact task, explicit base and ordered full SHAs', () => {
  assertCandidate(membership, 'task-123', task);
  assertCandidate(membership, 'task-123', { ...task, changes: [{ repo: 'owner/two', base: a, commits: [b] }] });
  assert.throws(() => assertCandidate(membership, 'other-task', task), /another task/);
  assert.throws(() => assertCandidate(membership, 'task-123', { ...task, changes: [{ repo: 'owner/unrelated', base: a, commits: [b] }] }), /outside/);

  for (const change of [{ repo: 'owner/one', base: a, commits: [] }, { repo: 'owner/one', base: a, commits: [a] }, { repo: 'owner/one', base: a, commits: [b, b] }, { repo: 'owner/one', base: a, commits: ['short'] }]) {
    assert.equal(changesSchema.safeParse([change]).success, false);
  }

  assert.equal(changesSchema.safeParse([]).success, false);
  assert.equal(changesSchema.safeParse([task.changes[0], task.changes[0]]).success, false);
});

test('checks/test/review scope equality ignores repo order, never task/base/commit-series identity', () => {
  const two = { ...task, changes: [...task.changes, { repo: 'owner/two', base: a, commits: [b] }] };

  assertSameChanges(two, { ...two, changes: [...two.changes].reverse() });
  assert.throws(() => assertSameChanges(task, { ...task, taskId: 'other' }), /match/);
  assert.throws(() => assertSameChanges(task, { ...task, changes: [{ ...task.changes[0], commits: [c, b] }] }), /match/);
  assert.throws(() => assertSameChanges(task, { ...task, changes: [{ ...task.changes[0], base: c, commits: [b] }] }), /match/);
  assert.throws(() => assertSameChanges(two, task), /match/);
  assert.throws(() => assertSameChanges(task, two), /match/);
  assert.throws(() => assertSameChanges(task, { ...task, changes: [{ ...task.changes[0], commits: [b] }] }), /match/);
  assert.throws(() => assertSameChanges(task, { ...task, changes: [task.changes[0], task.changes[0]] }), /Duplicate/);
});
