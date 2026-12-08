import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, lstatSync, realpathSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyNative } from '../../.github/qrspi-hosted/pi.ts';
export const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
export const repository = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const nativeRoot = '/var/tmp/vibe-kanban/worktrees/46e5-vd-multi-instanc/gh-agentic-workflows/.github/qrspi-spec-kit/.venv';
export const cli = join(nativeRoot, 'bin/specify');
export function tree(root: string) {
  const files: Record<string, string> = {};
  function visit(dir: string) {
    for (const name of readdirSync(join(root, dir)).sort()) {
      if (name === '__pycache__' || name.endsWith('.pyc')) continue;
      const rel = dir ? dir + '/' + name : name, path = join(root, rel), stat = lstatSync(path);
      if (stat.isSymbolicLink()) { files[rel] = 'link:' + realpathSync(path); continue; }
      if (stat.isDirectory()) visit(rel); else if (stat.isFile()) files[rel] = sha(readFileSync(path));
      else throw Error('Unsupported resource: ' + rel);
    }
  }
  visit(''); return files;
}
/** Explicit qualification command writes a proposed machine lock. Normal run NEVER
 * records/updates this lock; parent review is required before accepting new bytes. */
export function environmentIdentity() {
  const references = [
    join(repository, '.github/qrspi-hosted/node_modules'), join(repository, 'packages/workflow-tools/node_modules'),
    join(nativeRoot, 'lib/python3.12/site-packages'),
  ].map(path => { const resolved = realpathSync(path), files = tree(resolved); return { path: resolved, files: Object.keys(files).length, sha: sha(JSON.stringify(files)) }; });
  return { node: process.version, nodePath: realpathSync(process.execPath), nodeSha: sha(readFileSync(process.execPath)),
    pythonPath: realpathSync(join(nativeRoot, 'bin/python')), pythonSha: sha(readFileSync(realpathSync(join(nativeRoot, 'bin/python')))),
    launcher: cli, launcherSha: sha(readFileSync(cli)), venvConfig: sha(readFileSync(join(nativeRoot, 'pyvenv.cfg'))), references };
}
export function qualifyEnvironment(lockPath = join(dirname(fileURLToPath(import.meta.url)), 'environment.lock.json')) {
  const expected = JSON.parse(readFileSync(lockPath, 'utf8')), actual = environmentIdentity();
  assert.deepEqual(actual, expected, 'RuntimeProvenance: unavailable or changed admitted runtime dependency');
  return { lockSha: sha(readFileSync(lockPath)), node: actual.node, references: actual.references };
}
export type Inventory = { version: 1; roots: Record<string, Record<string, string>>; sourceVector: { repository: string; commit: string; dirtyBytes: string }[] };
export function captureInventory(root: string): Inventory {
  const roots = Object.fromEntries(['definition', 'runtime', 'workspace/.specify/workflows/proof-turn', 'workspace/.specify/workflows/proof-flow'].map(name => [name, tree(join(root, name))]));
  return { version: 1, roots, sourceVector: [{ repository: 'local/proof', commit: '208bdfe7111f892d6e0e177e26d84d726252d280', dirtyBytes: sha(JSON.stringify(roots.runtime)) }] };
}
export function verifyRestored(root: string, admitted: Inventory, sessionPath: string, expectedSession: string, enginePath: string) {
  const actual = captureInventory(root);
  assert.deepEqual(actual, admitted, 'AdmittedClosure: missing, extra or changed resource/runtime bytes');
  qualifyEnvironment(join(root, 'runtime/poc/workflow-v2-proof/environment.lock.json'));
  const session = readFileSync(sessionPath, 'utf8');
  assert(session.endsWith('\n'), 'NativeSettlement: incomplete session');
  const rows = session.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(rows[0].id, expectedSession, 'NativeSettlement: wrong session');
  const lastUser = rows.findLastIndex(row => row.type === 'message' && row.message?.role === 'user');
  assert(lastUser >= 0, 'NativeSettlement: missing current turn');
  try { verifyNative(rows.slice(lastUser).map(row => JSON.stringify(row))); }
  catch { throw Error('NativeSettlement: current turn not normally settled'); }
  assert.equal(rows.filter(row => row.type === 'model_change').at(-1)?.modelId, 'gpt-6-astra', 'NativeSettlement: model mismatch');
  assert(['paused', 'failed'].includes(JSON.parse(readFileSync(enginePath, 'utf8')).status), 'NativeSettlement: engine not resumable');
  return { inventorySha: sha(JSON.stringify(admitted)), sessionSha: sha(session), session: expectedSession, verified: true };
}
if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--record-proposed-lock') {
  writeFileSync(join(dirname(fileURLToPath(import.meta.url)), 'environment.lock.json'), JSON.stringify(environmentIdentity(), null, 2) + '\n');
  console.log('Wrote explicit proposed machine lock; no runtime auto-qualification. Review before use.');
}
