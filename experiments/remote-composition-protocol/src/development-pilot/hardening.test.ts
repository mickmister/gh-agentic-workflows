import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, symlink, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseCandidate } from './candidate.js';
import { childEnvironment } from './environment.js';
import { checkFixture, runPilot } from './pilot.js';
import { createFixture } from './local.js';
import { openCodeTransport, type Transport } from './opencode.js';
import { dockerArguments, IMAGE } from './docker.js';
import { runProcess } from './process.js';

async function setup() {
  const base = fileURLToPath(new URL('../../.pilot-private/', import.meta.url));

  await mkdir(base, { recursive: true, mode: 0o700 });
  const cwd = await mkdtemp(join(base, 'harden-'));

  await createFixture(cwd);

  return cwd;
}

test('candidate language rejects arbitrary source; no candidate module is executed', async () => {
  for (const source of ['export const answer = () => 42;\nconsole.log("attack");',
    'export const answer = () => (process.exit(),42);', 'export const answer = () => 42;\n\n',
    'export const answer = () => 1e2;', 'export const answer = () => 042;',
    'export const answer = () => 42; //comment', 'import "node:fs";']) assert.throws(() => parseCandidate(source), /Unsafe candidate/);

  assert.equal(parseCandidate('export const answer = () => 42;\n'), 42);
  const cwd = await setup();
  const marker = join(cwd, 'executed');

  await writeFile(join(cwd, 'answer.mjs'), `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'bad'); export const answer = () => 42;`);
  await assert.rejects(checkFixture(cwd, new AbortController().signal, 1000), /Unsafe candidate/);
  await assert.rejects(access(marker));
});

test('candidate symlinks rejected', async () => {
  const cwd = await setup();

  await symlink('answer.mjs', join(cwd, 'link.mjs'));
  // Create a fresh fixture directory with only a symlink candidate.
  const linked = join(cwd, 'linked');

  await mkdir(linked);
  await symlink('../answer.mjs', join(linked, 'answer.mjs'));
  await symlink('../answer.test.mjs', join(linked, 'answer.test.mjs'));
  await assert.rejects(checkFixture(linked, new AbortController().signal, 1000));
});

test('approval cannot qualify a changed reviewed candidate', async () => {
  const cwd = await setup();

  const transport: Transport = async turn => {
    turn.onSession(turn.sessionId ?? `original-${turn.role}`);

    if (turn.phase === 'interview') return 'Read-only fixture interview';

    await writeFile(join(cwd, 'answer.mjs'), `export const answer = () => ${turn.role === 'implementer' ? 42 : 43};\n`);

    return JSON.stringify({ status: turn.role === 'implementer' ? 'implemented' : 'approved', summary: 'fixture' });
  };

  const result = await runPilot({ cwd, transport, evidence: async () => {}, timeoutMs: 1000 });

  assert.equal(result.main.ok, false);
  assert.match(result.main.error ?? '', /Reviewed candidate changed/);
  assert.equal(result.interviews.reviewer?.ok, true);
});

test('resumed CLI rejects missing or mismatching fresh session ID', async () => {
  const cwd = await setup();

  for (const event of [{ type: 'text', part: { text: 'answer' } },
    { type: 'text', sessionID: 'replacement', part: { text: 'answer' } }]) {
    const transport = openCodeTransport(async () => {}, async () => ({ code: 0, stderr: '', stdout: JSON.stringify(event) + '\n' }));

    await assert.rejects(transport({ role: 'reviewer', phase: 'interview', prompt: 'read only', cwd, sessionId: 'original',
      signal: new AbortController().signal, timeoutMs: 100, onSession: () => {} }), /fresh session|session changed/);
  }
});

test('checks receive only fixed allowlisted environment; default process environment is empty', async () => {
  const cwd = await setup();
  const code = 'process.stdout.write(JSON.stringify(process.env))';
  const empty = await runProcess(process.execPath, ['-e', code], { cwd, timeoutMs: 1000 });
  const checks = await runProcess(process.execPath, ['-e', code], { cwd, timeoutMs: 1000, env: childEnvironment() });

  assert.deepEqual(JSON.parse(empty.stdout), {});
  assert.deepEqual(JSON.parse(checks.stdout), { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8', TZ: 'UTC' });
});

test('Docker proof arguments are offline, least privilege and exactly four readonly binds', () => {
  const args = dockerArguments('/owned/package', '/owned/node');
  const mounts = args.filter((_, index) => args[index - 1] === '--mount');

  assert.equal(mounts.length, 4);
  assert.ok(mounts.every(mount => mount.endsWith(',readonly')));
  assert.deepEqual(mounts.map(mount => mount.split(',')[2]), ['dst=/app/node_modules', 'dst=/app/src/development-pilot', 'dst=/app/package.json', 'dst=/usr/local/bin/node']);
  assert.ok(args.includes(IMAGE));
  assert.equal(args[args.indexOf('--network') + 1], 'none');
  assert.equal(args[args.indexOf('--user') + 1], '1000:1000');
  assert.equal(args[args.indexOf('--cap-drop') + 1], 'ALL');
  assert.ok(args.includes('--read-only') && args.includes('--rm'));
  assert.ok(args.includes('no-new-privileges'));
  assert.ok(args.includes('/tmp:rw,mode=1777') && args.includes('/app/.pilot-private:rw,mode=1777'));
  assert.deepEqual(args.slice(-5), ['node', '--import', 'tsx', 'src/development-pilot/local.ts', '--fixture']);
});
