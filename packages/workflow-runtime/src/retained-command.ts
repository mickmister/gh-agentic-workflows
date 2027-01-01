import { spawn } from 'node:child_process';
import { open, mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

/** No execFile buffer or per-command lifetime. Raw streams are private, complete
 * evidence; callers choose previews separately. Cancellation joins the child. */
export async function retainedCommand(command: string, args: string[], options: {
  cwd?: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal; logs: string;
}) {
  options.signal?.throwIfAborted();
  await mkdir(options.logs, { recursive: true, mode: 0o700 });
  const id = randomUUID(), stdoutPath = join(options.logs, `${id}.stdout`), stderrPath = join(options.logs, `${id}.stderr`);
  const out = await open(stdoutPath, 'wx', 0o600), err = await open(stderrPath, 'wx', 0o600), started = Date.now();
  let code: number | null = null;

  try {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env, detached: true, stdio: ['ignore', out.fd, err.fd] });

    const cancel = () => { if (child.pid) try { process.kill(-child.pid, 'SIGKILL'); } catch {} };

    options.signal?.addEventListener('abort', cancel, { once: true });

    try {
      if (options.signal?.aborted) cancel();

      code = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    } finally { options.signal?.removeEventListener('abort', cancel); cancel(); }
  } finally { await out.close(); await err.close(); }

  const durationMs = Date.now() - started;

  await writeFile(join(options.logs, `${id}.operation.json`), JSON.stringify({ executable: command, started, durationMs, code,
    stdoutBytes: (await stat(stdoutPath)).size, stderrBytes: (await stat(stderrPath)).size, complete: true }), { mode: 0o600 }).catch(() => { /* Optional usage metadata never changes command success. */ });
  const result = { stdout: await readFile(stdoutPath, 'utf8'), stderr: await readFile(stderrPath, 'utf8'), stdoutPath, stderrPath, code, durationMs };

  options.signal?.throwIfAborted();

  if (code !== 0) throw Object.assign(Error(`Command failed (${code}): ${command}`), result);

  return result;
}

/** Character windows preserve exact string concatenation, including Unicode.
 * Page size bounds model context, never the amount of retrievable evidence. */
export function evidenceWindow(text: string, args: { offset?: unknown; length?: unknown } = {}) {
  const offset = args.offset === undefined ? 0 : Number(args.offset), length = args.length === undefined ? 16000 : Number(args.length);

  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1) throw Error('Invalid evidence window');

  const end = Math.min(text.length, offset + Math.min(length, 64000));

  return { text: text.slice(offset, end), offset, next: end < text.length ? end : null, total: text.length, bytes: Buffer.byteLength(text), completeRetention: true };
}
