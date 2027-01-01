import { constants } from 'node:fs';
import { lstat, open, readdir, realpath, mkdir, chmod, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { encodeCheckpoint, decodeCheckpoint, type Checkpoint } from '../../workflow-tools/src/recovery.ts';

/** Capture only AFTER host-owned processes/tools are stopped and drained. Roots
 * are explicit trusted paths; credentials, sockets, build caches and .git must
 * not be selected as checkpoint state. Unsupported entries fail closed. */
export async function captureRecoveryFiles(roots: Record<string, string>, metadata: Omit<Checkpoint, 'roots' | 'entries'>): Promise<Checkpoint> {
  const entries: Checkpoint['entries'] = [];
  let bytes = 0;

  const visit = async (absolute: string, path: string, depth = 0): Promise<void> => {
    if (depth > 64 || entries.length >= 8192) throw new Error('Checkpoint tree exceeds bound');

    const before = await lstat(absolute, { bigint: true });

    if (before.mode & 0o7000n) throw new Error('Special checkpoint mode bits unsupported');

    const mode = Number(before.mode & 0o777n);

    if (before.isDirectory()) {
      entries.push({ path, kind: 'directory', mode });

      for (const child of (await readdir(absolute)).sort()) {
        // Git authority is restored from the pinned source vector separately,
        // never copied from arbitrary worktree metadata.
        if (child === '.git') continue;

        await visit(join(absolute, child), `${path}/${child}`, depth + 1);
      }
    } else if (before.isFile()) {
      if (before.nlink !== 1n) throw new Error('Hard-linked checkpoint files unsupported');

      bytes += Number(before.size);

      if (bytes > 16_000_000) throw new Error('Checkpoint bytes exceed bound');

      const handle = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW);

      try {
        const initial = await handle.stat({ bigint: true });

        if (initial.ino !== before.ino || initial.dev !== before.dev || initial.size !== before.size) throw new Error('Checkpoint changed during capture');

        // Bounded positioned reads, including a growth probe; never readFile an
        // untrusted growing file into unbounded memory.
        const buffer = Buffer.alloc(Number(initial.size) + 1);
        let offset = 0;

        while (offset < buffer.length) {
          const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);

          if (!bytesRead) break;

          offset += bytesRead;
        }

        if (offset !== Number(initial.size)) throw new Error('Checkpoint changed during capture');

        entries.push({ path, kind: 'file', mode, data: buffer.subarray(0, offset).toString('base64') });
      } finally { await handle.close(); }
    } else throw new Error('Symlinks and special checkpoint entries unsupported');

    const after = await lstat(absolute, { bigint: true });

    if (before.ino !== after.ino || before.dev !== after.dev || before.mode !== after.mode || before.size !== after.size
      || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) throw new Error('Checkpoint changed during capture');
  };

  const selected = Object.entries(roots).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);

  for (const [name, root] of selected) {
    if (!/^[a-zA-Z0-9][\w-]{0,79}$/.test(name) || !(await lstat(root)).isDirectory()
      || await realpath(root) !== resolve(root)) throw new Error('Expected explicit real checkpoint root');

    await visit(root, name);
  }

  const value = { ...metadata, roots: selected.map(([name]) => name), entries };

  return decodeCheckpoint(encodeCheckpoint(value));
}

/** Restore a whole generation into one NEW container. No overlay: absence
 * preserves deletions. A failed restore never exposes a partially written tree.
 * The destination must be a unique host-owned path, never an active workspace. */
export async function restoreRecoveryFiles(raw: Checkpoint, destination: string) {
  const value = decodeCheckpoint(encodeCheckpoint(raw));
  const parent = dirname(resolve(destination));

  if (await realpath(parent) !== parent) throw new Error('Restore parent must be real');

  const target = resolve(destination), staging = join(parent, `.checkpoint-${randomUUID()}`);

  // Reserve the target before writing, avoiding rename replacing an existing
  // empty directory. This private container is marked incomplete until rename.
  await mkdir(target, { mode: 0o700 });

  try {
    await mkdir(staging, { mode: 0o700 });
    const directories = value.entries.filter(e => e.kind === 'directory').sort((a, b) => a.path.split('/').length - b.path.split('/').length);

    for (const item of directories) await mkdir(join(staging, item.path), { mode: 0o700 });

    for (const item of value.entries) if (item.kind === 'file') {
      const file = await open(join(staging, item.path), 'wx', 0o600);

      try { await file.writeFile(Buffer.from(item.data, 'base64')); await file.chmod(item.mode); await file.sync(); }
      finally { await file.close(); }
    }

    for (const item of [...directories].reverse()) {
      await chmod(join(staging, item.path), item.mode);
    }

    await rename(staging, join(target, 'generation'));

    return join(target, 'generation');
  } catch (error) {
    await rm(target, { recursive: true, force: true });

    throw error;
  } finally { await rm(staging, { recursive: true, force: true }); }
}
