import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { arch, platform, release } from 'node:os';
import { test } from 'node:test';
import { pinWorkspace, provisionWorkspace, type WorkspacePin } from './index.js';

// All Git writes (including fixture commits) are confined to disposable local repositories.
function git(cwd: string, ...args: string[]): string {
  return execFileSync('/usr/bin/git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: {
    PATH: '/usr/bin:/bin', HOME: '/nonexistent-task-workspace-fixture', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  } }).trim();
}

async function fixture(root: string) {
  const repositories = [];

  for (const name of ['api', 'web']) {
    const origin = path.join(root, `origin-${name}`);

    await mkdir(origin);
    git(origin, 'init', '-b', 'main');
    await mkdir(path.join(origin, 'src'));
    await writeFile(path.join(origin, 'src', 'value.txt'), `old ${name}\n`);
    await symlink('src/value.txt', path.join(origin, 'value-link'));
    git(origin, 'add', '.');
    git(origin, 'commit', '-m', 'disposable fixture base');
    repositories.push({ repo: `fixture/${name}`, origin, directory: `repos/${name}` });
  }

  const input = { runId: 'run-one', source: { repositories: repositories.map(({ repo }) => ({ repo, branch: 'main' })) },
    repositories, agents: [{ id: 'implementer', cwd: 'repos/api' }] };

  return { input, pin: await pinWorkspace(input) };
}

async function temporary(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(path.join(process.cwd(), '.task-workspace-test-'));

  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('two-repo cold restore, moved branch keeps old pins, warm resume preserves cwd and edits', async t => {
  await temporary(async root => {
    const { pin, input } = await fixture(root);
    const cold = await provisionWorkspace(pin, path.join(root, 'runs'));

    assert.equal(cold.resumed, false);
    assert.equal(cold.branch, 'task-runs/run-one');

    for (const repo of pin.repositories) {
      assert.equal(git(path.join(cold.root, repo.directory), 'rev-parse', 'HEAD'), repo.sha);
      assert.equal(git(path.join(cold.root, repo.directory), 'remote'), '');
    }

    const actor = cold.agents.implementer;

    assert.equal((await actor.exec('pwd')).stdout.trim(), actor.cwd);
    assert.equal((await actor.exec('cat value-link')).stdout, 'old api\n');
    assert.equal(await actor.git.branch(), cold.branch);
    await actor.exec('printf "local edit\n" > scratch.txt');

    for (const repo of input.repositories) {
      // Replace the branch with an unrelated root: the old pin is no longer reachable.
      git(repo.origin, 'checkout', '--orphan', 'replacement');
      await writeFile(path.join(repo.origin, 'src', 'value.txt'), 'new branch tip\n');
      git(repo.origin, 'add', '.');
      git(repo.origin, 'commit', '-m', 'disposable branch movement');
      git(repo.origin, 'branch', '-M', 'main');
      assert.notEqual(git(repo.origin, 'rev-parse', 'main'), pin.repositories.find(item => item.repo === repo.repo)!.sha);
    }

    const serializedPin = JSON.parse(JSON.stringify(pin)) as WorkspacePin;
    const warm = await provisionWorkspace(serializedPin, path.join(root, 'runs'));

    assert.equal(warm.resumed, true);
    assert.equal(warm.agents.implementer.cwd, actor.cwd);
    assert.equal((await warm.agents.implementer.exec('cat scratch.txt')).stdout, 'local edit\n');
    assert.match(await warm.agents.implementer.git.status(), /scratch.txt/);
    assert.equal((await warm.agents.implementer.exec('pwd')).stdout.trim(), actor.cwd);

    // Simulate lost checkout: remove it and rebuild using only the durable pin and local origins.
    await rm(cold.root, { recursive: true });

    const restored = await provisionWorkspace(serializedPin, path.join(root, 'runs'));

    assert.equal(restored.agents.implementer.cwd, actor.cwd);
    assert.equal((await restored.agents.implementer.exec('cat src/value.txt')).stdout, 'old api\n');
    assert.equal(await restored.agents.implementer.git.branch(), cold.branch);
    assert.equal(await restored.agents.implementer.git.status(), '');

    const second = await provisionWorkspace({ ...pin, runId: 'run-two' }, path.join(root, 'runs'));

    assert.notEqual(second.root, restored.root);
    assert.notEqual(second.branch, restored.branch);
    assert.equal(git(input.repositories[0].origin, 'branch', '--list', 'task-runs/*'), '');
    t.diagnostic(JSON.stringify({ platform: platform(), arch: arch(), kernel: release(), node: process.version, coldMs: cold.elapsedMs, warmMs: warm.elapsedMs, restoreMs: restored.elapsedMs, secondRunMs: second.elapsedMs }));
  });
});

test('reject unsafe membership, overlapping paths, credentials, aliases, and pin replacement', async () => {
  await temporary(async root => {
    const { input, pin } = await fixture(root);

    for (const directory of ['../escape', '/absolute', 'repos/../escape', 'repos//api', 'repos/.git', 'repos/api;echo']) {
      await assert.rejects(pinWorkspace({ ...input, repositories: [{ ...input.repositories[0], directory }, input.repositories[1]] }));
    }

    await assert.rejects(pinWorkspace({ ...input, repositories: [input.repositories[0], input.repositories[0]] }));
    await assert.rejects(pinWorkspace({ ...input, repositories: [{ ...input.repositories[0], repo: 'other/repo' }, input.repositories[1]] }));
    await assert.rejects(pinWorkspace({ ...input, agents: [{ id: 'tester', cwd: 'outside' }] }));
    await assert.rejects(pinWorkspace({ ...input, repositories: [{ ...input.repositories[0], directory: 'repos' }, input.repositories[1]] }));

    for (const origin of ['https://user:secret@example.invalid/repo', 'file:///tmp/repo', '/tmp/repo?token=secret']) {
      await assert.rejects(pinWorkspace({ ...input, repositories: [{ ...input.repositories[0], origin }, input.repositories[1]] }));
    }

    const runs = path.join(root, 'runs');

    await provisionWorkspace(pin, runs);
    await assert.rejects(provisionWorkspace({ ...pin, agents: [{ id: 'different', cwd: 'repos/api' }] }, runs), /different pin/);
    await assert.rejects(provisionWorkspace(pin, input.repositories[0].origin), /overlaps/);
    // Also reject a deeper runs root inside an origin, before creating directories.
    await assert.rejects(provisionWorkspace(pin, path.join(input.repositories[0].origin, 'nested-runs')), /overlaps/);

    const partial = path.join(runs, 'partial');

    await mkdir(partial);
    await assert.rejects(provisionWorkspace({ ...pin, runId: 'partial' }, runs), /incomplete/);
  });
});

test('reject identical, trailing-slash alias and nested origins before Git access', async () => {
  await temporary(async root => {
    const { input, pin } = await fixture(root);
    const origin = input.repositories[0].origin;

    for (const [first, second, message] of [
      [origin, origin, /Overlapping repositories/],
      [origin, `${origin}/`, /credential-free absolute local path/],
      [`${origin}/`, origin, /credential-free absolute local path/],
      [origin, `${origin}/nested`, /Overlapping repositories/],
      [`${origin}/nested`, origin, /Overlapping repositories/],
    ] as const) {
      const repositories = input.repositories.map((repo, index) => ({ ...repo, origin: index === 0 ? first : second }));

      await assert.rejects(pinWorkspace({ ...input, repositories }), message);
      // Persisted pins must obey the same validation, not only new pin creation.
      await assert.rejects(provisionWorkspace({ ...pin, repositories: pin.repositories.map((repo, index) => ({ ...repo, origin: index === 0 ? first : second })) }, path.join(root, 'runs')), message);
    }
  });
});

test('Git helpers are bound to agent cwd and reject outside and symlink directories', async () => {
  await temporary(async root => {
    const { pin, input } = await fixture(root);
    const ready = await provisionWorkspace(pin, path.join(root, 'runs'));
    const agent = ready.agents.implementer;

    for (const helper of [agent.git.status, agent.git.branch]) {
      await helper();
      await helper(agent.cwd);

      for (const directory of [root, input.repositories[0].origin, '/etc', '../api', `${agent.cwd}/../api`, path.join(ready.root, 'repos/web')]) {
        await assert.rejects(helper(directory), /Git directory must equal agent cwd/);
      }
    }

    const alias = path.join(ready.root, 'alias');

    await symlink(agent.cwd, alias);

    for (const helper of [agent.git.status, agent.git.branch]) {
      await assert.rejects(helper(alias), /Git directory must equal agent cwd/);
      await helper();
    }

    await rm(alias);
    await rm(agent.cwd, { recursive: true });
    await symlink(input.repositories[0].origin, agent.cwd);

    for (const helper of [agent.git.status, agent.git.branch]) {
      await assert.rejects(helper(agent.cwd), /Symlink/);
      await assert.rejects(helper(), /Symlink/);
    }
  });
});

test('reject symlink origins, destination ancestors and escaping tracked symlinks on resume', async () => {
  await temporary(async root => {
    const { input, pin } = await fixture(root);
    const link = path.join(root, 'linked-origin');

    await symlink(input.repositories[0].origin, link);
    await assert.rejects(pinWorkspace({ ...input, repositories: [{ ...input.repositories[0], origin: link }, input.repositories[1]] }), /Symlink/);

    const actual = path.join(root, 'actual-runs');
    const alias = path.join(root, 'alias-runs');

    await mkdir(actual);
    await symlink(actual, alias);
    await assert.rejects(provisionWorkspace(pin, alias), /Symlink/);

    const ready = await provisionWorkspace(pin, actual);

    await symlink('/etc/passwd', path.join(ready.root, 'repos/api/leak'));
    await assert.rejects(provisionWorkspace(pin, actual), /Symlink/);
    await assert.rejects(ready.agents.implementer.exec('pwd'), /Symlink/);
    await symlink('/etc/passwd', path.join(input.repositories[0].origin, 'tracked-link'));
    git(input.repositories[0].origin, 'add', '.');
    git(input.repositories[0].origin, 'commit', '-m', 'disposable symlink fixture');
    await pinWorkspace(input);
    // Remove the worktree link so pinning can read the commit, whose tree still contains a symlink.
    await rm(path.join(input.repositories[0].origin, 'tracked-link'));

    const unsafeTree = await pinWorkspace({ ...input, runId: 'unsafe-tree' });

    await assert.rejects(provisionWorkspace(unsafeTree, actual), /Symlink/);
  });
});

test('dependency links require explicit trust; metadata, state and cwd aliases remain forbidden', async () => {
  await temporary(async root => {
    const { pin } = await fixture(root);
    const runs = path.join(root, 'runs');
    const store = path.join(root, 'trusted-store');

    await mkdir(store);
    await writeFile(path.join(store, 'package.json'), '{"name":"fixture-dependency"}');

    const ready = await provisionWorkspace(pin, runs);
    const agent = ready.agents.implementer;

    await mkdir(path.join(agent.cwd, 'node_modules'));
    await symlink(store, path.join(agent.cwd, 'node_modules', 'dep'));
    await assert.rejects(provisionWorkspace(pin, runs), /Symlink/);

    const trusted = await provisionWorkspace(pin, runs, { toolchainPath: ['/usr/local/bin', '/usr/bin', '/bin'], dependencyRoots: [store] });

    assert.equal((await trusted.agents.implementer.exec('node -p \'require("./node_modules/dep/package.json").name\'')).stdout.trim(), 'fixture-dependency');
    await assert.rejects(trusted.agents.implementer.exec('pwd', { cwd: path.join(agent.cwd, 'node_modules/dep') }), /Symlink/);
    await symlink('../src', path.join(agent.cwd, 'src-alias'));
    await assert.rejects(trusted.agents.implementer.exec('pwd'), /ENOENT/);
    await rm(path.join(agent.cwd, 'src-alias'));

    const metadata = path.join(agent.cwd, '.git', 'config');
    const saved = path.join(root, 'saved-config');

    await writeFile(saved, await readFile(metadata));
    await rm(metadata);
    await symlink(saved, metadata);
    await assert.rejects(provisionWorkspace(pin, runs, { toolchainPath: ['/bin'], dependencyRoots: [store] }), /Symlink/);
    await rm(metadata);
    await writeFile(metadata, await readFile(saved));

    const state = path.join(ready.root, 'workspace-state.json');
    const stateCopy = path.join(root, 'saved-state');

    await writeFile(stateCopy, await readFile(state));
    await rm(state);
    await symlink(stateCopy, state);
    await assert.rejects(provisionWorkspace(pin, runs), /Symlink/);
    await assert.rejects(trusted.agents.implementer.exec('pwd'), /Symlink/);
  });
});

test('dependency roots cannot broaden protected boundaries or name missing/non-directory stores', async () => {
  await temporary(async root => {
    const { pin } = await fixture(root);
    const runs = path.join(root, 'runs');
    const ready = await provisionWorkspace(pin, runs);
    const actor = ready.agents.implementer;
    const store = path.join(root, 'store');
    const file = path.join(root, 'not-directory');

    await mkdir(store);
    await writeFile(file, 'fixture');

    for (const dependencyRoot of [root, runs, ready.root, actor.cwd, path.join(ready.root, '.home'), ...pin.repositories.map(repo => repo.origin)]) {
      await assert.rejects(provisionWorkspace(pin, runs, { toolchainPath: ['/bin'], dependencyRoots: [dependencyRoot] }), /overlaps protected/);
    }

    await assert.rejects(provisionWorkspace(pin, runs, { toolchainPath: ['/bin'], dependencyRoots: [path.join(root, 'missing')] }), /ENOENT/);
    await assert.rejects(provisionWorkspace(pin, runs, { toolchainPath: ['/bin'], dependencyRoots: [file] }), /canonical directory/);
    await symlink(store, path.join(root, 'store-alias'));
    await assert.rejects(provisionWorkspace(pin, runs, { toolchainPath: ['/bin'], dependencyRoots: [path.join(root, 'store-alias')] }), /Symlink/);
    await mkdir(path.join(actor.cwd, 'node_modules'));

    const runtime = { toolchainPath: ['/bin'], dependencyRoots: [store] };
    const trusted = await provisionWorkspace(pin, runs, runtime);
    const link = path.join(actor.cwd, 'node_modules', 'protected');

    for (const target of [path.join(actor.cwd, '.git'), path.join(actor.cwd, '.git/config'), path.join(ready.root, 'workspace-state.json'), path.join(ready.root, '.home'), path.join(ready.root, 'repos/web'), pin.repositories[0].origin]) {
      await symlink(path.relative(path.dirname(link), target), link);
      await assert.rejects(provisionWorkspace(pin, runs, runtime), /protected/);
      await assert.rejects(trusted.agents.implementer.exec('true'), /protected/);
      await rm(link);
    }

    // A link through a trusted store still resolves to a protected checkout target.
    await symlink(path.join(actor.cwd, '.git'), path.join(store, 'metadata'));
    await symlink(path.join(store, 'metadata'), link);
    await assert.rejects(provisionWorkspace(pin, runs, runtime), /protected/);
  });
});

test('sanitized local shell environment, Git config isolation, cwd validation and honest failures', async () => {
  await temporary(async root => {
    const { pin } = await fixture(root);
    const old = process.env.TASK_WORKSPACE_SENTINEL;

    process.env.TASK_WORKSPACE_SENTINEL = 'secret-sentinel-not-to-inherit';

    try {
      const result = await provisionWorkspace(pin, path.join(root, 'runs'));
      const agent = result.agents.implementer;
      const env = (await agent.exec('env')).stdout;

      assert.doesNotMatch(env, /secret-sentinel|TASK_WORKSPACE_SENTINEL|SSH_AUTH_SOCK|GITHUB_TOKEN/);
      assert.match(env, /GIT_CONFIG_GLOBAL=\/dev\/null/);
      assert.equal((await agent.exec('git config --get core.hooksPath')).stdout.trim(), '/dev/null');
      await assert.rejects(agent.exec('pwd', { cwd: root }), /outside repositories/);
      await assert.rejects(agent.exec('pwd', { cwd: `${agent.cwd}/../api` }), /outside repositories/);
      await assert.rejects(agent.exec('env', { env: { TOKEN: 'secret' } }), /trusted launch/);
      assert.deepEqual(await agent.exec('printf output; printf diagnostic >&2; exit 7'), {
        stdout: 'output', stderr: 'diagnostic', exitCode: 7,
      });

      const state = await readFile(path.join(result.root, 'workspace-state.json'), 'utf8');

      assert.doesNotMatch(state, /secret-sentinel/);
      assert.equal('commits' in JSON.parse(state), false);
    } finally {
      if (old === undefined) delete process.env.TASK_WORKSPACE_SENTINEL;
      else process.env.TASK_WORKSPACE_SENTINEL = old;
    }
  });
});
