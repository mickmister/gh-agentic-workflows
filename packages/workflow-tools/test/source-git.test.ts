import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm, symlink, readFile, readdir, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir, devNull } from 'node:os';
import { createHash } from 'node:crypto';
import { SourceGitResolver, SourceGitError } from '../src/source-git.ts';
import { runSourceGit } from '../src/source-git-process.ts';
import { sourceVectorDigest } from '../src/contracts.ts';

function git(dir: string, ...args: string[]) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: { ...process.env,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull, GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.test',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.test' } }).trim();
}

async function fixture() {
  const root = await mkdtemp(join(homedir(), 'source-git-'));
  const a = join(root, 'a'), b = join(root, 'b');

  await mkdir(a); git(a, 'init', '--quiet', '--initial-branch=main');
  git(a, 'remote', 'add', 'origin', 'https://github.com/owner/a.git');
  await writeFile(join(a, 'file'), 'one'); git(a, 'add', 'file'); git(a, 'commit', '--quiet', '-m', 'one');
  const first = git(a, 'rev-parse', 'HEAD');

  await writeFile(join(a, 'file'), 'two'); git(a, 'commit', '--quiet', '-am', 'two');
  const second = git(a, 'rev-parse', 'HEAD');

  git(root, 'clone', '--quiet', '--bare', a, b);
  git(b, 'config', 'remote.origin.url', 'https://github.com/owner/b.git');
  const config = { workspace: 'fixture', root, bindings: [
    { repo: 'a', repository: 'owner/a', path: 'a', branch: 'refs/heads/main', context: first },
    { repo: 'b', repository: 'owner/b', path: 'b', branch: 'refs/heads/main', context: first },
  ] };

  return { root, a, b, first, second, config, resolver: new SourceGitResolver(config), cleanup: () => rm(root, { recursive: true, force: true }) };
}

async function treeDigest(root: string) {
  const hash = createHash('sha256');

  async function visit(dir: string) {
    for (const entry of (await readdir(dir)).sort()) {
      const path = join(dir, entry), stat = await lstat(path);

      hash.update(path.slice(root.length));

      if (stat.isDirectory()) await visit(path); else hash.update(await readFile(path));
    }
  }

  await visit(root);

  return hash.digest('hex');
}

test('real normal and bare repositories: complete context, stable digest, frozen initial heads and no effects', async () => {
  const f = await fixture();

  try {
    const before = await treeDigest(f.root);
    const snapshot = await f.resolver.resolve({ kind: 'development', repos: ['a'] });

    assert.deepEqual(snapshot.sources, [
      { repo: 'a', repository: 'owner/a', base: f.second, commit: f.second },
      { repo: 'b', repository: 'owner/b', commit: f.first },
    ]);
    assert.equal(snapshot.initialHeads.a, f.second);
    assert.equal(await treeDigest(f.root), before);
    const reordered = new SourceGitResolver({ ...f.config, bindings: [...f.config.bindings].reverse() });

    assert.equal((await reordered.resolve({ kind: 'development', repos: ['a'] })).digest, snapshot.digest);
    assert.equal(snapshot.digest, await sourceVectorDigest('fixture', [...snapshot.sources].reverse()));
    git(f.a, 'update-ref', 'refs/heads/main', f.first);
    assert.equal(snapshot.sources[0].commit, f.second);
    assert.equal(snapshot.initialHeads.a, f.second);
    assert.ok(Object.isFrozen(snapshot) && Object.isFrozen(snapshot.sources) && Object.isFrozen(snapshot.sources[0]) && Object.isFrozen(snapshot.initialHeads));
    assert.equal((await f.resolver.resolve({ kind: 'development', repos: ['a'] })).initialHeads.a, f.first);
    const both = await f.resolver.resolve({ kind: 'development', repos: ['b', 'a'] });

    assert.equal(both.initialHeads.b, f.second);
    assert.notEqual(both.digest, snapshot.digest);
  } finally { await f.cleanup(); }
});

test('review commits must be exact commits, on authorized branch, with base ancestor of head', async () => {
  const f = await fixture();

  try {
    const before = await treeDigest(f.root);
    const review = (base: string, head: string) => f.resolver.resolve({ kind: 'review', changes: [{ repo: 'a', base, head }] });

    assert.deepEqual((await review(f.first, f.second)).sources[0], { repo: 'a', repository: 'owner/a', base: f.first, commit: f.second });
    await review(f.first, f.first); // historic review and empty changes are explicitly supported
    await assert.rejects(review(f.second, f.first), /ancestor/);
    await assert.rejects(review('0'.repeat(40), f.second), SourceGitError);
    await assert.rejects(review(f.first, 'HEAD'), /Invalid/);
    await assert.rejects(review(f.first, '--help'), /Invalid/);
    await assert.rejects(review(f.first, git(f.a, 'rev-parse', 'HEAD^{tree}')), /commit object/);
    assert.equal(await treeDigest(f.root), before);
    git(f.a, 'checkout', '--quiet', '--orphan', 'unrelated'); git(f.a, 'commit', '--quiet', '-am', 'unrelated');
    const unrelated = git(f.a, 'rev-parse', 'HEAD');

    await assert.rejects(review(unrelated, unrelated), /ancestor/);
    git(f.a, 'tag', '-a', 'tagged', '-m', 'tag');
    await assert.rejects(review(f.first, git(f.a, 'rev-parse', 'refs/tags/tagged')), /commit object/);
  } finally { await f.cleanup(); }
});

test('authority rejects unknown/duplicate aliases, caller fields, repository mismatches and path escapes', async () => {
  const f = await fixture();

  try {
    for (const repos of [['missing'], ['a', 'a']]) await assert.rejects(f.resolver.resolve({ kind: 'development', repos }));
    await assert.rejects(f.resolver.resolve({ kind: 'development', repos: ['a'], root: '/' } as any));
    const configure = (patch: object) => new SourceGitResolver({ ...f.config, bindings: [{ ...f.config.bindings[0], ...patch }] });

    assert.throws(() => configure({ path: '../a' }));
    assert.throws(() => configure({ path: '/a' }));
    assert.throws(() => configure({ branch: '--help' }));
    assert.throws(() => configure({ branch: 'main' }));
    assert.throws(() => configure({ branch: 'refs/heads/main^{commit}' }));
    assert.throws(() => new SourceGitResolver({ ...f.config, bindings: [f.config.bindings[0], f.config.bindings[0]] }));
    await assert.rejects(configure({ repository: 'other/a' }).resolve({ kind: 'development', repos: ['a'] }), /identity mismatch/);
    await symlink(f.a, join(f.root, 'link'));
    await assert.rejects(configure({ path: 'link' }).resolve({ kind: 'development', repos: ['a'] }), /Symlink/);
    await rm(join(f.root, 'link'));
    await symlink(join(f.a, '.git', 'objects'), join(f.b, 'objects', 'escape'));
    await assert.rejects(f.resolver.resolve({ kind: 'development', repos: ['a'] }), /Symlink/);
  } finally { await f.cleanup(); }
});

test('full refs avoid ambiguity; missing refs and unavailable unchanged context fail without effects', async () => {
  const f = await fixture();

  try {
    git(f.a, 'tag', 'main', f.first); // short main is ambiguous; fully qualified branch is not
    const before = await treeDigest(f.root);

    assert.equal((await f.resolver.resolve({ kind: 'development', repos: ['a'] })).initialHeads.a, f.second);
    const config = structuredClone(f.config);

    config.bindings[0].branch = 'refs/heads/missing';
    await assert.rejects(new SourceGitResolver(config).resolve({ kind: 'development', repos: ['a'] }), (error: unknown) => {
      assert.ok(error instanceof SourceGitError); assert.notEqual(error.status, 0); assert.ok(error.stderr.length);

      return true;
    });
    config.bindings[0].branch = 'main'; assert.throws(() => new SourceGitResolver(config), /fully qualified/);
    config.bindings[0].branch = 'refs/heads/main'; config.bindings[1].context = 'f'.repeat(40);
    await assert.rejects(new SourceGitResolver(config).resolve({ kind: 'development', repos: ['a'] }), SourceGitError);
    assert.equal(await treeDigest(f.root), before);
  } finally { await f.cleanup(); }
});

test('unsupported local states are explicit (gitfiles, alternates, includes, shallow and partial)', async () => {
  const f = await fixture();

  try {
    const resolve = () => f.resolver.resolve({ kind: 'development', repos: ['a'] });

    for (const file of ['objects/info/alternates', 'info/grafts']) {
      await writeFile(join(f.a, '.git', file), '/missing\n'); await assert.rejects(resolve(), /unsupported/); await rm(join(f.a, '.git', file));
    }

    await writeFile(join(f.a, '.git', 'shallow'), f.first + '\n'); await assert.rejects(resolve(), /Shallow/); await rm(join(f.a, '.git', 'shallow'));
    git(f.a, 'config', 'remote.origin.promisor', 'true'); await assert.rejects(resolve(), /Partial/); git(f.a, 'config', '--unset', 'remote.origin.promisor');
    const config = await readFile(join(f.a, '.git', 'config'), 'utf8');

    await writeFile(join(f.a, '.git', 'config'), config + '\n[include]\n path = /missing\n');
    await assert.rejects(resolve(), /includes/); await writeFile(join(f.a, '.git', 'config'), config);
    await mkdir(join(f.root, 'gitfile')); await writeFile(join(f.root, 'gitfile', '.git'), 'gitdir: ../a/.git\n');
    const altered = structuredClone(f.config);

    altered.bindings[0].path = 'gitfile';
    await assert.rejects(new SourceGitResolver(altered).resolve({ kind: 'development', repos: ['a'] }), /gitfiles/);
  } finally { await f.cleanup(); }
});

test('preflight abort and short resolution deadline preserve failure reason', async () => {
  const f = await fixture();

  try {
    const reason = new Error('host canceled');

    await assert.rejects(f.resolver.resolve({ kind: 'development', repos: ['a'] }, { signal: AbortSignal.abort(reason) }), e => e === reason);
    await assert.rejects(f.resolver.resolve({ kind: 'development', repos: ['a'] }, { timeoutMs: 1 }), (e: any) => e.name === 'TimeoutError');
    // Every failed/canceled read leaves the repository usable.
    assert.equal(git(f.a, 'rev-parse', 'refs/heads/main'), f.second);
    assert.equal((await f.resolver.resolve({ kind: 'development', repos: ['a'] })).initialHeads.a, f.second);
  } finally { await f.cleanup(); }
});

test('metadata special files and oversized config fail promptly in real repositories', { timeout: 10000 }, async () => {
  const f = await fixture();
  const configPath = join(f.a, '.git', 'config');
  const original = await readFile(configPath);

  try {
    const resolve = () => f.resolver.resolve({ kind: 'development', repos: ['a'] }, { timeoutMs: 500 });

    await writeFile(configPath, Buffer.alloc(1_000_001, 32));
    await assert.rejects(resolve(), /config exceeds/);
    await rm(configPath);
    await mkdir(configPath);
    await assert.rejects(resolve(), /regular file/);
    await rm(configPath, { recursive: true });

    if (process.platform !== 'win32') {
      execFileSync('mkfifo', [configPath]);
      const start = performance.now();

      await assert.rejects(resolve(), /Special Git metadata/);
      assert.ok(performance.now() - start < 2000, 'FIFO rejection must not wait for a writer');
      await rm(configPath);
      const special = join(f.a, '.git', 'objects', 'special');

      execFileSync('mkfifo', [special]);
      await assert.rejects(resolve(), /Special Git metadata/);
      await rm(special);
    }

    await writeFile(configPath, original);
    assert.equal((await f.resolver.resolve({ kind: 'development', repos: ['a'] })).initialHeads.a, f.second);
  } finally { await f.cleanup(); }
});

async function waitFor(check: () => Promise<boolean>, message: string) {
  const deadline = performance.now() + 5000;

  while (!await check()) {
    assert.ok(performance.now() < deadline, message);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

function gone(pid: number) {
  try { process.kill(pid, 0);

    return false; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true;

    throw error; }
}

// Git itself executes a controlled local alias, so readiness proves an in-flight
// real Git operation. Test-only alias authority never enters the resolver API.
for (const mode of ['host abort', 'deadline'] as const) test(`active Git ${mode}: readiness, TERM/KILL escalation and descendant cleanup`,
  { skip: process.platform === 'win32', timeout: 15000 }, async () => {
    const f = await fixture();
    const control = await mkdtemp(join(homedir(), 'source-git-process-'));
    const script = join(control, 'block.cjs'), ready = join(control, 'ready');
    const controller = new AbortController();
    const reason = new Error('controlled host cancellation');
    let active: Promise<string> | undefined;
    let pids: number[] = [];

    try {
      await writeFile(script, `
const {spawn} = require('node:child_process');
const {writeFileSync} = require('node:fs');
process.on('SIGTERM', () => {});
const child = spawn(process.execPath, ['-e', 'process.on("SIGTERM",()=>process.exit(0)); process.send("ready"); setInterval(()=>{},1000)'], {stdio:['ignore','inherit','inherit','ipc']});
child.on('message', () => writeFileSync(process.argv[2], JSON.stringify([process.ppid, process.pid, child.pid])));
setInterval(()=>{},1000);
`);
      const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
      const before = await treeDigest(f.root);
      const signal = mode === 'deadline' ? AbortSignal.timeout(2000) : controller.signal;

      active = runSourceGit(f.a, ['-c', `alias.block=!exec ${quote(process.execPath)} ${quote(script)} ${quote(ready)}`, 'block'], signal);
      // Attach rejection handling before waiting for readiness.
      const rejected = assert.rejects(active, mode === 'deadline' ? (e: any) => e.name === 'TimeoutError' : e => e === reason);

      await waitFor(async () => {
        try { pids = JSON.parse(await readFile(ready, 'utf8'));

          return true; }
        catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;

          throw e; }
      }, 'Git alias and descendant must become ready');
      assert.ok(pids.every(pid => !gone(pid)));
      const start = performance.now();

      if (mode === 'host abort') controller.abort(reason);

      await rejected;
      assert.ok(performance.now() - start >= 200, 'TERM-resistant process requires KILL grace period');
      assert.ok(performance.now() - start < 5000, 'active operation must settle promptly');
      // close reaps the direct Git child, not orphaned grandchildren. SIGKILL
      // delivery and the OS/init reaping those descendants are asynchronous.
      // Require eventual disappearance, not an impossible same-tick guarantee;
      // persistent leaks still fail this bounded real-process assertion.
      await waitFor(async () => pids.every(gone), `surviving alias/descendant after cleanup deadline: ${pids.join(',')}`);
      assert.equal(await treeDigest(f.root), before);
    } finally {
      controller.abort(reason);

      for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch {} }

      await active?.catch(() => {});
      await rm(control, { recursive: true, force: true });
      await f.cleanup();
    }
  });

test('real Git output limit and spawn failure retain truthful errors without source/ref effects', { timeout: 10000 }, async () => {
  const f = await fixture();

  try {
    const blobPath = join(f.root, 'large');

    await writeFile(blobPath, Buffer.alloc(1_100_000, 65));
    const oid = git(f.a, 'hash-object', '-w', blobPath);
    const before = await treeDigest(f.root);

    await assert.rejects(runSourceGit(f.a, ['cat-file', 'blob', oid], AbortSignal.timeout(5000)), /output exceeded/);
    const oldPath = process.env.PATH;

    try {
      process.env.PATH = join(f.root, 'nonexistent-bin');
      await assert.rejects(runSourceGit(f.a, ['status'], AbortSignal.timeout(5000)), (error: any) => error.code === 'ENOENT' && !(error instanceof SourceGitError));
    } finally { process.env.PATH = oldPath; }

    assert.equal(await treeDigest(f.root), before);
    assert.equal(git(f.a, 'rev-parse', 'refs/heads/main'), f.second);
  } finally { await f.cleanup(); }
});

test('frozen real-Git vector supplies deployment provenance without refreshing moved branches', async () => {
  const { loadDeployment } = await import('../src/deployment.ts');
  const f = await fixture();

  try {
    const snapshot = await f.resolver.resolve({ kind: 'development', repos: ['a'] });

    git(f.a, 'update-ref', 'refs/heads/main', f.first);
    const before = await treeDigest(f.root);
    const deployment = { repository: 'private/catalog', commit: f.first, path: 'workflows/catalog.json' };
    const runtime = { repository: 'private/runtime', commit: f.second, path: 'release.json' };
    const loaded = await loadDeployment({ deployment, runtime, sources: snapshot.sources, supportedCapabilities: [] }, { read: async request => {
      assert.deepEqual(request, { ...deployment, maxBytes: 128000 });

      return { ...deployment, type: 'file', text: '[]' };
    }, list: async () => { throw new Error('Empty catalog must not list'); } });

    assert.deepEqual(loaded.provenance.sources, snapshot.sources);
    assert.equal(loaded.provenance.sources[0].base, f.second);
    assert.equal(loaded.provenance.sources[0].commit, f.second);
    assert.deepEqual(loaded.provenance.sources[1], { repo: 'b', repository: 'owner/b', commit: f.first });
    assert.equal(await sourceVectorDigest(snapshot.workspace, loaded.provenance.sources), snapshot.digest);
    assert.equal(await treeDigest(f.root), before);
  } finally { await f.cleanup(); }
});
