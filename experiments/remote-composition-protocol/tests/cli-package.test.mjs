import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const staged = join(root, 'dist/alohak');

test('compiled npm package works outside the checkout through a bin symlink', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'alohak-package-'));

  try {
    const target = join(temp, 'node_modules/alohak');

    await cp(staged, target, { recursive: true });
    const pkg = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'));

    assert.equal(pkg.name, 'alohak');
    assert.equal(pkg.version, '0.1.0-prealpha.0');
    assert.equal(pkg.type, 'module');
    assert.equal(pkg.scripts, undefined);
    assert.deepEqual(Object.keys(pkg.dependencies).sort(), [
      '@clack/prompts', '@electric-sql/pglite', '@opentelemetry/api',
      '@tanstack/workflow-core', '@tanstack/workflow-runtime',
      '@tanstack/workflow-store-drizzle-postgres', 'drizzle-orm', 'typescript', 'zod',
    ].sort());
    // Supply only the declared production dependencies, not the experiment's full node_modules.
    for (const name of Object.keys(pkg.dependencies)) {
      const link = join(temp, 'node_modules', name);

      await mkdir(join(link, '..'), { recursive: true });
      await symlink(await realpath(join(root, 'node_modules', name)), link);
    }

    const bin = join(temp, 'node_modules/.bin/alohak');

    await mkdir(join(bin, '..'), { recursive: true });
    await symlink('../alohak/lib/cli.js', bin);
    assert.ok((await lstat(join(target, pkg.bin.alohak))).mode & 0o111);
    assert.match(await readFile(join(target, pkg.bin.alohak), 'utf8'), /^#!\/usr\/bin\/env node\n/);
    const env = { ...process.env, ALOHAK_HOME: 'deliberately-relative', NODE_OPTIONS: '' };
    const cli = (...args) => spawnSync(bin, args, { cwd: temp, env, encoding: 'utf8' });

    for (const flag of ['--version', '-v']) {
      const result = cli(flag);

      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), pkg.version);
    }

    for (const flag of ['--help', '-h']) {
      const result = cli(flag);

      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /local-budget or local-release/);
      assert.match(result.stdout, /watch \[runId\] \[--once\]/);
    }

    env.ALOHAK_HOME = join(temp, 'absent-home');
    for (const workspace of ['.', join(temp, 'repo')]) {
      const develop = cli('run', 'develop', '--workspace', workspace, '--task', 'Add regression coverage');

      assert.equal(develop.status, 1);
      assert.match(develop.stderr, /Develop unavailable:.*trusted.*No task was started/);
      assert.equal(develop.stdout, '');
      await assert.rejects(lstat(env.ALOHAK_HOME), { code: 'ENOENT' });
    }
    const malformedDevelop = cli('run', 'develop', '--workspace', '.');

    assert.equal(malformedDevelop.status, 1);
    assert.match(malformedDevelop.stderr, /Usage: alohak run develop/);
    // Trusted application imports the compiled route; block PGlite resolution to
    // prove develop never loads the legacy local storage/runtime closure.
    const loader = join(temp, 'deny-storage.mjs');
    const launcher = join(temp, 'trusted-launch.mjs');

    await writeFile(loader, `export async function resolve(specifier, context, next) {
      if (specifier.includes('pglite')) throw Error('PGlite forbidden in develop route');
      return next(specifier, context);
    }`);
    await writeFile(launcher, `import assert from 'node:assert/strict';
      import { runCli } from './node_modules/alohak/lib/cli.js';
      const mode = process.argv[2];
      let calls = 0;
      const ids = [];
      const host = async input => {
        calls++;
        ids.push(input.runId);
        assert.equal(input.workspace, process.cwd());
        assert.equal(input.task, 'Controlled task');
        assert.match(input.runId, /^[0-9a-f-]{36}$/);
        await new Promise(resolve => setTimeout(resolve, 5));
        if (mode === 'throw') throw Error('PRIVATE_HOST_DIAGNOSTICS');
        if (mode === 'invalid') return { runId: input.runId, status: 'integrated', commit: 'not-a-sha' };
        if (mode === 'wrong-id') return { runId: 'another-run', status: 'integrated', commit: '3'.repeat(40) };
        if (mode === 'private') return { runId: input.runId, status: 'integrated', commit: '3'.repeat(40), interviews: 'PRIVATE_INTERVIEW' };
        return { runId: input.runId, status: mode === 'success' ? 'integrated' : mode,
          ...(mode === 'success' ? { commit: '3'.repeat(40) } : {}) };
      };
      const args = ['run', 'develop', '--workspace', '.', '--task', 'Controlled task'];
      if (mode === 'syntax') args.push('--workspace', '.');
      const code = await runCli(args, { developHost: host });
      assert.equal(calls, mode === 'syntax' ? 0 : 1);
      if (mode === 'success') {
        assert.equal(await runCli(args, { developHost: host }), 0);
        assert.equal(calls, 2);
        assert.notEqual(ids[0], ids[1]);
      }
      process.exitCode = code;
    `);
    for (const mode of ['success', 'blocked', 'unknown', 'invalid', 'wrong-id', 'private', 'throw', 'syntax']) {
      const result = spawnSync(process.execPath, ['--no-warnings', '--experimental-loader', loader, launcher, mode], { cwd: temp, env, encoding: 'utf8' });

      assert.equal(result.status, mode === 'success' ? 0 : 1, result.stderr);
      assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE_|PGlite forbidden/);
      if (mode === 'syntax') {
        assert.equal(result.stdout, '');
        assert.match(result.stderr, /Usage:/);
      } else {
        assert.equal(result.stderr, '');
        const outputs = result.stdout.trim().split('\n').map(line => JSON.parse(line));

        assert.equal(outputs.length, mode === 'success' ? 2 : 1);
        for (const output of outputs) {
          assert.match(output.runId, /^[0-9a-f-]{36}$/);
          assert.equal(output.status, mode === 'success' ? 'integrated' : mode === 'blocked' ? 'blocked' : 'unknown');
          assert.deepEqual(Object.keys(output).sort(), mode === 'success' ? ['commit', 'runId', 'status'] : ['runId', 'status']);
        }
      }
      await assert.rejects(lstat(env.ALOHAK_HOME), { code: 'ENOENT' });
    }
    // Independent import counterexamples: argv[1] is '-' for stdin and 'run'
    // for eval. Neither is an existing script. Import itself must stay silent.
    const importProbe = `import assert from 'node:assert/strict';
      const logs = [];
      const errors = [];
      const log = console.log;
      const error = console.error;
      console.log = (...args) => logs.push(args);
      console.error = (...args) => errors.push(args);
      const { runCli } = await import('./node_modules/alohak/lib/cli.js');
      assert.deepEqual(logs, []);
      assert.deepEqual(errors, []);
      assert.equal(process.exitCode, undefined);
      let calls = 0;
      const code = await runCli(['run', 'develop', '--workspace', '.', '--task', 'Import probe'], {
        developHost: async input => {
          calls++;
          assert.equal(input.workspace, process.cwd());
          assert.equal(input.task, 'Import probe');
          return { runId: input.runId, status: 'integrated', commit: '4'.repeat(40) };
        }
      });
      assert.equal(code, 0);
      assert.equal(calls, 1);
      assert.deepEqual(errors, []);
      assert.equal(logs.length, 1);
      const output = JSON.parse(logs[0][0]);
      assert.equal(output.status, 'integrated');
      assert.equal(output.commit, '4'.repeat(40));
      assert.match(output.runId, /^[0-9a-f-]{36}$/);
      console.log = log;
      console.error = error;
      console.log('explicit-host-once');
    `;
    for (const kind of ['stdin', 'eval']) {
      const args = ['--no-warnings', '--experimental-loader', loader, '--input-type=module',
        ...(kind === 'stdin' ? ['-'] : ['--eval', importProbe]),
        'run', 'develop', '--workspace', '.', '--task', 'Must not execute implicitly'];
      const result = spawnSync(process.execPath, args, {
        cwd: temp, env, encoding: 'utf8', ...(kind === 'stdin' ? { input: importProbe } : {}),
      });

      assert.equal(result.status, 0, `${kind}: ${result.stderr}`);
      assert.equal(result.stdout, 'explicit-host-once\n');
      assert.equal(result.stderr, '');
      await assert.rejects(lstat(env.ALOHAK_HOME), { code: 'ENOENT' });
    }
    const { createDevelopWorkflow } = await import(pathToFileURL(join(target, 'lib/develop/cli.js')).href);

    assert.throws(() => createDevelopWorkflow(undefined), /Develop unavailable/);
    const { defineWorkflowRuntime, inMemoryWorkflowExecutionStore } = await import(pathToFileURL(join(temp, 'node_modules/@tanstack/workflow-runtime/dist/index.js')).href);
    const base = '1'.repeat(40);
    const commit = '2'.repeat(40);
    const squash = '3'.repeat(40);
    const work = { runId: 'compiled-develop', cwd: temp, repo: 'local/repo', base };
    const calls = [];
    const workflow = createDevelopWorkflow({
      workspace: {
        async prepare() { return work; },
        async candidate(work, changes) { return { work, changes, commit: squash }; },
        async check(candidate) { return { ok: true, commit: candidate.commit, summary: 'Offline compiled check' }; },
        async integrate(candidate) { calls.push('integrate'); return { commit: candidate.commit }; },
      },
      agents: {
        async implement(_, signal) {
          assert.ok(signal instanceof AbortSignal);
          return { taskId: work.runId, changes: [{ repo: work.repo, base, commits: [commit] }] };
        },
        async review({ candidate }) { return { decision: 'approve', commit: candidate.commit, feedback: '' }; },
        async interview({ role }) { calls.push(role); return 'Offline retrospective'; },
      },
    });
    const runtime = defineWorkflowRuntime({ store: inMemoryWorkflowExecutionStore(), telemetry: false,
      workflows: { develop: { version: 'v1', load: async () => workflow } } });
    const developed = await runtime.startRun({ workflowId: 'develop', runId: work.runId,
      input: { runId: work.runId, workspace: temp, task: 'Offline compiled contract qualification' } });

    assert.equal(developed.kind, 'completed');
    assert.deepEqual(developed.run.output.main, { status: 'integrated', commit: squash });
    assert.deepEqual(calls, ['integrate', 'implementer', 'reviewer']);
    for (const mode of ['base-only', 'mutating-review']) {
      let integrations = 0;
      const invalidWork = { ...work, runId: `compiled-${mode}` };
      const invalidWorkflow = createDevelopWorkflow({
        workspace: {
          async prepare() { return invalidWork; },
          async candidate(work, changes) { return { work, changes, commit: mode === 'base-only' ? base : squash }; },
          async check(candidate) { return { ok: true, commit: candidate.commit, summary: '' }; },
          async integrate(candidate) { integrations++; return { commit: candidate.commit }; },
        },
        agents: {
          async implement() { return { taskId: invalidWork.runId, changes: [{ repo: work.repo, base, commits: [commit] }] }; },
          async review({ candidate, check }) {
            candidate.commit = '4'.repeat(40);
            check.commit = candidate.commit;
            return { decision: 'approve', commit: candidate.commit, feedback: '' };
          },
          async interview() { return 'Offline retrospective'; },
        },
      });
      const invalidRuntime = defineWorkflowRuntime({ store: inMemoryWorkflowExecutionStore(), telemetry: false,
        workflows: { develop: { version: 'v1', load: async () => invalidWorkflow } } });
      const rejected = await invalidRuntime.startRun({ workflowId: 'develop', runId: invalidWork.runId,
        input: { runId: invalidWork.runId, workspace: temp, task: 'Compiled identity regression' } });

      assert.equal(rejected.kind, 'completed');
      assert.equal(rejected.run.output.main.status, 'blocked', mode);
      assert.match(rejected.run.output.main.reason, mode === 'base-only' ? /original base/ : /Stale review commit/);
      assert.equal(integrations, 0, mode);
    }
    const developFiles = await readdir(join(target, 'lib/develop'));

    assert.deepEqual(developFiles.sort(), ['cli.js', 'contracts.js', 'workflow.js']);
    for (const name of developFiles) {
      assert.doesNotMatch(await readFile(join(target, 'lib/develop', name), 'utf8'), /pglite|develop-noop|development-pilot/);
    }
    const watch = cli('watch', '--once');

    assert.equal(watch.status, 0, watch.stderr);
    await assert.rejects(lstat(env.ALOHAK_HOME), { code: 'ENOENT' });
    const invalid = cli('not-a-command');

    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /Commands:/);
    const nonTTY = cli();

    assert.equal(nonTTY.status, 1);
    assert.match(nonTTY.stderr, /needs a TTY/);

    const { sourceManifests } = await import(pathToFileURL(join(target, 'lib/manifest.js')).href);
    const manifests = sourceManifests();

    assert.deepEqual(manifests.map(item => item.id).sort(), ['local-budget', 'local-release']);
    const original = await readFile(join(root, 'src/local-runner/workflows.ts'));
    const hash = createHash('sha256').update(original).digest('hex');

    for (const manifest of manifests) {
      assert.equal(manifest.files['workflows.ts'], hash);
      assert.equal(manifest.location.file, 'workflows.ts');
      assert.ok(manifest.operations.length > 0);
      assert.ok(manifest.operations.every(operation => operation.line > 0));
    }

    const { workflows } = await import(pathToFileURL(join(target, 'lib/workflows.js')).href);

    assert.deepEqual(Object.keys(workflows).sort(), ['local-budget', 'local-release']);
    assert.deepEqual((await readdir(join(target, 'lib'))).filter(name => name.endsWith('.ts')).sort(), ['catalog.ts', 'forms.ts', 'workflows.ts']);
    const pack = JSON.parse(execFileSync('npm', ['pack', staged, '--dry-run', '--json', '--ignore-scripts'], { cwd: temp, encoding: 'utf8' }))[0];
    const paths = pack.files.map(file => file.path);

    assert.ok(paths.includes('lib/cli.js'));
    assert.ok(paths.includes('lib/workflows.ts'));
    assert.ok(paths.includes('README.md'));
    assert.ok(paths.includes('lib/develop/workflow.js'));
    assert.ok(!paths.some(path => /node_modules|\.test\.|develop-noop|develop\.example|\.gif|\.png|scripts\//.test(path)));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
