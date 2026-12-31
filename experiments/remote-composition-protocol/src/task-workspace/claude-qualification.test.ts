import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { assertObservation, assertValues, observeWithoutEdits, qualificationOptions, requireNativeCredentialQualification } from './claude-qualification.js';
import { nativeFixture } from './native-fixture.js';
import { syntheticCredentialPreflight } from './credential-preflight.js';

test('real two-origin fixture preserves writer edits through pinned warm resume and independently reads them', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'workspace-offline-'));
  const phases: string[] = [];
  let firstCwd: string | undefined;
  const expected = { api: 'offline-api\n', web: 'offline-web\n' };

  try {
    const result = await nativeFixture(async (role, workspace, phase) => {
      phases.push(`${phase}:${role}`);
      firstCwd ??= workspace.cwd;
      assert.equal(workspace.cwd, firstCwd);
      assert.equal(workspace.launch.env.CLAUDE_CODE_OAUTH_TOKEN, undefined);

      if (role === 'writer' && phase === 'cold') {
        for (const [repo, value] of Object.entries(expected)) {
          await writeFile(path.resolve(workspace.cwd, '..', repo, 'value.txt'), value);
        }
      }

      await assertValues(workspace, expected);

      if (role === 'reviewer') {
        await observeWithoutEdits(path.resolve(workspace.cwd, '..'), async () => {
          const observed: Record<string, string> = {};

          for (const repo of ['api', 'web']) {
            observed[repo] = await readFile(path.resolve(workspace.cwd, '..', repo, 'value.txt'), 'utf8');
          }

          return JSON.stringify(observed);
        }, expected);
      }
    }, { privateRoot: root });

    assert.equal(result.mode, 'parent-session-callback');
    assert.deepEqual(phases, ['cold:writer', 'cold:reviewer', 'warm:writer', 'warm:reviewer']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('review evidence rejects stale or fabricated observation, ignored files and real Git commits', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'workspace-review-'));
  const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: '/usr/bin:/bin', HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' } });
  const expected = { api: 'new\n', web: 'other\n' };

  try {
    git('init', '-b', 'main');
    await writeFile(path.join(root, '.gitignore'), 'ignored\n');
    git('add', '.');
    git('commit', '-m', 'initial');
    assert.throws(() => assertObservation(JSON.stringify({ api: 'old\n', web: 'other\n' }), expected));
    assert.throws(() => assertObservation('review passed', expected));
    await observeWithoutEdits(root, async () => JSON.stringify(expected), expected);
    await assert.rejects(observeWithoutEdits(root, async () => {
      await writeFile(path.join(root, 'ignored'), 'reviewer edit');

      return JSON.stringify(expected);
    }, expected), /Reviewer changed/);
    await assert.rejects(observeWithoutEdits(root, async () => {
      git('commit', '--allow-empty', '-m', 'unauthorized reviewer commit');

      return JSON.stringify(expected);
    }, expected), /Reviewer changed/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('SDK role launch is isolated from ordinary command environment and retains native coding tools', () => {
  const workspace = { cwd: '/private/repos/api', launch: { cwd: '/private/repos/api', env: { PATH: '/bin', HOME: '/ordinary' } } };
  const writer = qualificationOptions(workspace, '/runtime/writer', '/opt/claude', 'synthetic-token');
  const reviewer = qualificationOptions(workspace, '/runtime/reviewer', '/opt/claude', 'synthetic-token', 'review-session');

  assert.equal('CLAUDE_CODE_OAUTH_TOKEN' in workspace.launch.env, false);
  assert.notEqual(writer.env!.HOME, reviewer.env!.HOME);
  assert.notEqual(writer.env!.CLAUDE_CONFIG_DIR, reviewer.env!.CLAUDE_CONFIG_DIR);
  assert.equal(reviewer.resume, 'review-session');
  assert.equal(writer.pathToClaudeCodeExecutable, '/opt/claude');
  assert.equal(writer.cwd, reviewer.cwd);
  assert.deepEqual(writer.tools, ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep']);
  assert.deepEqual(reviewer.tools, writer.tools);
  assert.deepEqual(reviewer.settingSources, []);
  assert.equal(reviewer.permissionMode, 'default');
  assert.equal(reviewer.allowDangerouslySkipPermissions, undefined);
});

test('actual failing Git child diagnostics stay captured by an outer process', () => {
  const fixtureUrl = new URL('./native-fixture.ts', import.meta.url).href;
  const code = `import { fixtureGit } from ${JSON.stringify(fixtureUrl)};
    try { fixtureGit('/tmp', '/nonexistent', '--synthetic-private-diagnostic'); }
    catch (error) {
      const diagnosticCaptured = String(error.stderr).includes('synthetic-private-diagnostic');
      console.log(JSON.stringify({ diagnosticCaptured }));
      process.exitCode = diagnosticCaptured ? 0 : 1;
    }`;
  const child = spawnSync(process.execPath, ['--import', fileURLToPath(new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url)), '--input-type=module', '--eval', code], {
    encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent' }, stdio: ['ignore', 'pipe', 'pipe'],
  });

  assert.equal(child.status, 0, 'Containment child failed');
  assert.equal(child.stderr, '', 'Child diagnostics escaped');
  assert.deepEqual(JSON.parse(child.stdout), { diagnosticCaptured: true });
});

test('installed tsx preflight starts with private writable TMPDIR and emits boolean-only receipts', async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'workspace-preflight-'));
  const launcher = fileURLToPath(new URL('../../node_modules/tsx/dist/cli.mjs', import.meta.url));
  const script = fileURLToPath(new URL('./credential-preflight.ts', import.meta.url));
  const env = { PATH: '/usr/bin:/bin', HOME: '/nonexistent', TMPDIR: temporary };

  try {
    const child = spawnSync(process.execPath, [launcher, script], {
      encoding: 'utf8', env: { ...env, TASK_WORKSPACE_PARENT_LIVE: 'disposable-linux-docker' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    assert.equal(child.status, 0, 'Installed tsx preflight failed');
    assert.equal(child.stderr, '', 'Preflight leaked diagnostics');
    assert.deepEqual(JSON.parse(child.stdout), {
      inheritedCanaryPresent: true, filteredCanaryAbsent: true, nativeCliBashQualified: false,
    });

    const denied = spawnSync(process.execPath, [launcher, script], {
      encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'],
    });

    assert.equal(denied.status, 1);
    assert.equal(denied.stderr, '');
    assert.deepEqual(JSON.parse(denied.stdout), { preflightFailed: true, nativeCliBashQualified: false });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test('synthetic canary controls demonstrate inheritance, not native CLI qualification; live gate stays closed', async () => {
  assert.deepEqual(syntheticCredentialPreflight(), {
    inheritedCanaryPresent: true, filteredCanaryAbsent: true, nativeCliBashQualified: false,
  });
  assert.throws(requireNativeCredentialQualification, /live use blocked/);

  const options = qualificationOptions({ cwd: '/fixture' }, '/runtime/reviewer', '/opt/claude/claude', 'synthetic');
  const context = { signal: new AbortController().signal, toolUseID: 'offline' };

  assert.equal((await options.canUseTool!('Bash', { command: 'git status' }, context)).behavior, 'allow');
  assert.equal((await options.canUseTool!('Task', {}, context)).behavior, 'deny');
  assert.equal((await options.canUseTool!('WebFetch', {}, context)).behavior, 'deny');
});
