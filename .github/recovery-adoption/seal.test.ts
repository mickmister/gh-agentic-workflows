import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, linkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { helperSource } from './pins.ts';

// This tests the maintained exported sealing function, never a copied substitute.
const helper = process.env.RECOVERY_HELPER!;

assert.equal(execFileSync('git', ['-C', helper, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), helperSource);
const { seal } = await import(pathToFileURL(join(helper, 'scripts/retain-recovery-evidence.ts')).href);

for (const mode of ['clean', 'running', 'wrong-source', 'symlink', 'hardlink']) test(`owned seal: ${mode}`, () => {
  const base = mkdtempSync(join(tmpdir(), 'adoption-seal-'));

  try {
    const pg = join(base, 'recovery-native-postgres'), privateRoot = join(base, 'recovery-private');

    mkdirSync(pg); mkdirSync(privateRoot); mkdirSync(join(pg, 'data'));
    writeFileSync(join(pg, 'data', 'fixture'), 'database fixture');
    writeFileSync(join(privateRoot, 'test.log'), 'private fixture');
    writeFileSync(join(pg, 'stopped.json'), JSON.stringify({ cleanStop: true, source: mode === 'wrong-source' ? 'other' : 'app-source' }));

    if (mode === 'running') writeFileSync(join(pg, 'data/postmaster.pid'), 'fixture');

    if (mode === 'symlink') symlinkSync(join(privateRoot, 'test.log'), join(privateRoot, 'unsafe'));

    if (mode === 'hardlink') linkSync(join(privateRoot, 'test.log'), join(privateRoot, 'unsafe'));

    const capture = () => seal(base, { source: 'app-source', helperSource }, 'failure');

    if (['symlink', 'hardlink'].includes(mode)) { assert.throws(capture);

      return; }

    const result = capture(); const payload = JSON.parse(gunzipSync(result.bytes).toString());

    assert.equal(result.cleanStop, mode === 'clean');
    assert.equal(payload.qualification, 'failure');
    assert.equal(payload.database.rawDatabaseIncluded, mode === 'clean');
    assert.equal(payload.files.some((file: any) => file.path.endsWith('/data/fixture')), mode === 'clean');
    assert(payload.files.some((file: any) => file.path.endsWith('/test.log')));
  } finally { rmSync(base, { recursive: true }); }
});
