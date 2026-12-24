import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, lstatSync, realpathSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyNative } from '../../../packages/workflow-runtime/src/pi.ts';

export const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
export const repository = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
export const nativeRoot = process.env.PROOF_NATIVE_ROOT ?? join(repository, 'toolchains/spec-kit/.venv');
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

  visit('');

  return files;
}

/** Explicit qualification command writes a proposed machine lock. Normal run NEVER
 * records/updates this lock; parent review is required before accepting new bytes. */
export function environmentIdentity() {
  const references = [
    join(repository, 'node_modules'), join(repository, 'packages/workflow-tools/node_modules'),
    join(nativeRoot, 'lib/python3.12/site-packages'),
  ].map(path => { const resolved = realpathSync(path), files = tree(resolved);

    return { path: resolved, files: Object.keys(files).length, sha: sha(JSON.stringify(files)) }; });

  return { node: process.version, nodePath: realpathSync(process.execPath), nodeSha: sha(readFileSync(process.execPath)),
    pythonPath: realpathSync(join(nativeRoot, 'bin/python')), pythonSha: sha(readFileSync(realpathSync(join(nativeRoot, 'bin/python')))),
    launcher: cli, launcherSha: sha(readFileSync(cli)), venvConfig: sha(readFileSync(join(nativeRoot, 'pyvenv.cfg'))), references };
}

export function qualifyEnvironment(lockPath = process.env.PROOF_ENVIRONMENT_LOCK ?? join(dirname(fileURLToPath(import.meta.url)), 'environment.lock.json')) {
  const expected = JSON.parse(readFileSync(lockPath, 'utf8')), actual = environmentIdentity();

  assert.deepEqual(actual, expected, 'RuntimeProvenance: unavailable or changed admitted runtime dependency');

  return { lockSha: sha(readFileSync(lockPath)), node: actual.node, references: actual.references };
}

export type Inventory = { version: 1; roots: Record<string, Record<string, string>>; sourceVector: { repository: string; commit: string; dirtyBytes: string }[] };

export function observedSourceIdentity() {
  const git = (...args: string[]) => execFileSync('git', ['-C', repository, ...args], { maxBuffer: 32 * 1024 * 1024 }).toString();
  const paths = [...new Set(git('ls-files', '--cached', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean))].sort();
  const overlay = Object.fromEntries(paths.map(path => {
    const absolute = join(repository, path);

    try { const stat = lstatSync(absolute);

      return [path, stat.isSymbolicLink() ? 'link:' + realpathSync(absolute) : sha(readFileSync(absolute))]; }
    catch (error: any) { if (error.code === 'ENOENT') return [path, 'deleted'];

      throw error; }
  }));

  return { repository: 'local/task-worktree', commit: git('rev-parse', 'HEAD').trim(), overlay, overlaySha: sha(JSON.stringify(overlay)) };
}

export function captureInventory(root: string): Inventory {
  const roots = Object.fromEntries(['definition', 'runtime', 'workspace/.specify/workflows/proof-turn', 'workspace/.specify/workflows/proof-flow'].map(name => [name, tree(join(root, name))]));
  const identity = JSON.parse(readFileSync(join(root, 'runtime/source-identity.json'), 'utf8'));

  assert(/^[a-f0-9]{40}$/.test(identity.commit) && identity.overlaySha === sha(JSON.stringify(identity.overlay)), 'SourceIdentity: invalid observed base/overlay');

  return { version: 1, roots, sourceVector: [{ repository: identity.repository, commit: identity.commit, dirtyBytes: sha(JSON.stringify({ overlay: identity.overlaySha, runtime: roots.runtime })) }] };
}

export function verifyRestored(root: string, admitted: Inventory, sessionPath: string, expectedSession: string, enginePath: string) {
  const actual = captureInventory(root);

  assert.deepEqual(actual, admitted, 'AdmittedClosure: missing, extra or changed resource/runtime bytes');
  qualifyEnvironment(process.env.PROOF_ENVIRONMENT_LOCK ?? join(root, 'runtime/tests/conformance/workflow-v2/environment.lock.json'));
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
  const target = process.argv[3];

  assert(target && target.startsWith('/') && !target.endsWith('/environment.lock.json'), 'Explicit new private proposed lock path required; historical lock is immutable');
  writeFileSync(target, JSON.stringify(environmentIdentity(), null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log('Wrote explicit proposed machine lock; no runtime auto-qualification. Review before use.');
}
