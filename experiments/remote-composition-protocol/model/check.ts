// Native FizzBee qualification and graph provenance. No first-party Python.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, readlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
export const digest = (p: string) => sha(readFileSync(p));

export function qualify(root: string) {
  const lock = JSON.parse(readFileSync(join(here, 'toolchain.lock.json'), 'utf8'));

  for (const [file, hash] of Object.entries(lock.artifacts)) {
    if (String(hash).startsWith('symlink:')) { assert.equal(`symlink:${readlinkSync(join(root, file))}`, hash, `PinnedToolSymlink:${file}`); continue; }

    assert.equal(digest(join(root, file)), hash, `PinnedToolArtifact:${file}`);
  }

  return digest(join(here, 'toolchain.lock.json'));
}

export function check(root: string, output: string) {
  const lockSha256 = qualify(root);
  const cases = [
    ['positive', 'RemoteProtocol', '', ''],
    ['lose-result', 'RemoteProtocol', 'MUTATION="lose-early-result"', 'RetainTerminalResults'],
    ['premature-fanin', 'RemoteProtocol', 'MUTATION="premature-fanin"', 'NoPrematureFanIn'],
    ['duplicate-notification', 'RemoteProtocol', 'MUTATION="duplicate-notification"', 'NotificationIdempotent'],
    ['missing-witness', 'RemoteProtocol', 'BAD_WITNESS=True', 'CompleteWitness'],
    ['pause-positive', 'PauseRetry', '', ''],
    ['global-pause', 'PauseRetry', 'MUTATION="global-pause"', 'IndependentProgress'],
  ];
  const results = [];

  for (const [name, model, cfg, failure] of cases) {
    const dir = join(output, name);

    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${model}.fizz`);

    copyFileSync(join(here, `${model}.fizz`), file);
    writeFileSync(join(dir, 'case.cfg'), cfg);
    const args = ['--preinit-hook-file', join(dir, 'case.cfg'), '--output-dir', join(dir, 'graph'), file];
    const r = spawnSync(join(root, 'fizz'), args, { encoding: 'utf8', timeout: 60000, maxBuffer: 10e6 });
    const log = r.stdout + r.stderr;

    writeFileSync(join(dir, 'checker.log'), log);
    assert(!r.error && !r.signal && !log.includes('Compilation failed'), `NativeToolCompleted:${name}`);

    if (failure) assert(log.includes('FAILED:') && log.includes(failure), `IntendedProperty:${name}:${failure}\n${log}`);
    else assert(r.status === 0 && log.includes('PASSED: Model checker completed successfully') && !log.includes('FAILED:'), `CompletedBanner:${name}\n${log}`);

    results.push({ name, model, cfg, expectedFailure: failure || null, modelSha256: digest(file), logSha256: digest(join(dir, 'checker.log')), graphSha256: failure ? null : digest(join(dir, 'graph/graph.dot')), status: r.status, nodes: Number(log.match(/Unique states: (\d+)/)?.[1] ?? 0) });
  }

  const summary = { lockSha256, results };

  writeFileSync(join(output, 'summary.json'), JSON.stringify(summary, null, 2));

  return summary;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [root, out] = process.argv.slice(2);

  assert(root && out, 'Usage: check.ts TOOL_ROOT PRIVATE_OUTPUT');
  console.log(JSON.stringify(check(resolve(root), resolve(out)), null, 2));
}
