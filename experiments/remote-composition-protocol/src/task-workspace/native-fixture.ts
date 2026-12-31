import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pinWorkspace, provisionWorkspace, type AgentWorkspace } from './index.js';

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/** Required native probes fail closed, including exact caller-supplied identity. */
export async function probeRuntime(actor: Pick<AgentWorkspace, 'cwd' | 'exec'>, expectedHome: string) {
  const probe = await actor.exec(`test "$HOME" = ${shellQuote(expectedHome)} && test "$(pwd -P)" = ${shellQuote(actor.cwd)} && pwd -P && node --version && pnpm --version && rg --version`);

  assert.equal(probe.exitCode, 0, probe.stderr);
  assert.equal(probe.stdout.split('\n')[0], actor.cwd);

  return probe;
}

/** Parent may supply a native agent session callback later. No agent is launched by default.
 * Callbacks are sequential; the parent owns separate session identities and reviewer instructions.
 */
export async function nativeFixture(session?: (role: 'writer' | 'reviewer', workspace: AgentWorkspace) => Promise<void>) {
  const root = await mkdtemp(path.join(process.cwd(), '.task-workspace-fixture-'));
  const git = (cwd: string, ...args: string[]) => execFileSync('/usr/bin/git', args, { cwd, encoding: 'utf8', env: {
    PATH: '/usr/bin:/bin', HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  } }).trim();

  try {
    const repositories = [];

    for (const name of ['api', 'web']) {
      const origin = path.join(root, name);

      await mkdir(origin);
      git(origin, 'init', '-b', 'main');
      await writeFile(path.join(origin, 'value.txt'), `old ${name}\n`);
      git(origin, 'add', '.');
      git(origin, 'commit', '-m', 'fixture');
      repositories.push({ repo: `fixture/${name}`, origin, directory: `repos/${name}` });
    }

    const pin = await pinWorkspace({ runId: 'native-fixture', source: { repositories: repositories.map(({ repo }) => ({ repo, branch: 'main' })) }, repositories,
      agents: [{ id: 'writer', cwd: 'repos/api' }, { id: 'reviewer', cwd: 'repos/api' }] });
    const runtime = { toolchainPath: ['/usr/local/bin', '/usr/bin', '/bin'] };
    const runs = path.join(root, 'runs');
    const cold = await provisionWorkspace(pin, runs, runtime);
    const probe = await probeRuntime(cold.agents.writer, path.join(cold.root, '.home'));

    if (session) {
      await session('writer', cold.agents.writer);
      await session('reviewer', cold.agents.reviewer);
    }

    for (const repo of repositories) {
      await writeFile(path.join(repo.origin, 'value.txt'), 'moved branch\n');
      git(repo.origin, 'add', '.');
      git(repo.origin, 'commit', '-m', 'moved');
    }

    const warm = await provisionWorkspace(pin, runs, runtime);

    await rm(cold.root, { recursive: true });

    const restore = await provisionWorkspace(pin, runs, runtime);

    for (const repo of pin.repositories) assert.equal(git(path.join(restore.root, repo.directory), 'rev-parse', 'HEAD'), repo.sha);

    return { mode: session ? 'parent-session-callback' : 'ordinary-native-subprocess-only', node: process.version,
      coldMs: cold.elapsedMs, warmMs: warm.elapsedMs, restoreMs: restore.elapsedMs, probe: probe.stdout };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(JSON.stringify(await nativeFixture()));
