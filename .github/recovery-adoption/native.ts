import assert from 'node:assert/strict';
import { mkdirSync, openSync, closeSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { helperSource } from './pins.ts';

try {
  const helper = process.env.RECOVERY_HELPER!;

  assert.equal(execFileSync('git', ['-C', helper, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), helperSource);
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), process.env.GITHUB_SHA);
  assert(['start', 'stop'].includes(process.argv[2]));
  const evidence = join(process.env.RUNNER_TEMP!, 'recovery-private');

  mkdirSync(evidence, { recursive: true, mode: 0o700 });
  const fd = openSync(join(evidence, `native-${process.argv[2]}.log`), 'wx', 0o600);

  try {
    const result = spawnSync(process.execPath, ['--experimental-strip-types', join(helper, 'scripts/native-recovery-postgres.ts'), process.argv[2]], { stdio: ['ignore', fd, fd], timeout: 10 * 60_000 });

    writeFileSync(join(evidence, `native-${process.argv[2]}.json`), JSON.stringify({ source: process.env.GITHUB_SHA, helperSource, status: result.status, signal: result.signal }));
    assert.equal(result.status, 0);
  } finally { closeSync(fd); }

  console.log('Owned PostgreSQL operation completed.');
} catch { console.error('Owned PostgreSQL operation failed; inspect private evidence.'); process.exitCode = 1; }
