// Linux runner only. No command arguments, environments or exception text are recorded.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, openSync, closeSync, readFileSync, readdirSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export type Owner = { pgid: number; start: string; boot: string };
export type Facts = { name: string; owner?: Owner; status: number | null; signal: string | null; timedOut: boolean; interrupted: boolean; launchFailed: boolean; cleanup: boolean };

function stat(pid: number) {
  const text = readFileSync(`/proc/${pid}/stat`, 'utf8');
  const fields = text.slice(text.lastIndexOf(')') + 2).split(' ');

  return { state: fields[0], group: Number(fields[2]), session: Number(fields[3]), start: fields[19] };
}

const boot = () => readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();

// Zombies have no open writer resources. Any other state (including D) is live.
export function liveMembers(owner: Owner) {
  assert.equal(boot(), owner.boot);
  const members: number[] = [];

  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;

    try {
      const s = stat(Number(name));

      if (s.group !== owner.pgid) continue;

      assert.equal(s.session, owner.pgid);
      assert(BigInt(s.start) >= BigInt(owner.start));

      if (Number(name) === owner.pgid) assert.equal(s.start, owner.start);

      if (!['Z', 'X'].includes(s.state)) members.push(Number(name));
    } catch (error: any) { if (error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error; }
  }

  return members;
}

export async function terminate(owner: Owner, termMs = 1000, killMs = 1000,
  inspect = liveMembers, signal = (pid: number, sig: NodeJS.Signals) => process.kill(pid, sig)) {
  try {
    for (const [sig, wait] of [['SIGTERM', termMs], ['SIGKILL', killMs]] as const) {
      if (!inspect(owner).length) return true;

      try { signal(-owner.pgid, sig); } catch (e: any) { if (e.code !== 'ESRCH') return false; }

      const until = Date.now() + wait;

      do { if (!inspect(owner).length) return true;

        await sleep(20); } while (Date.now() < until);
    }

    return inspect(owner).length === 0;
  } catch { return false; }
}

function save(path: string, value: unknown) {
  writeFileSync(`${path}.tmp`, JSON.stringify(value), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

export async function runOwned(root: string, name: string, command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number }) {
  assert.match(name, /^[a-z-]+$/);
  const registry = join(root, 'producers');

  mkdirSync(registry, { recursive: true, mode: 0o700 });
  const record = join(registry, `${name}.json`);

  // Exclusive admission; an interrupted launch with no identity is unknown, not quiescent.
  writeFileSync(record, JSON.stringify({ name, cleanup: false }), { flag: 'wx', mode: 0o600 });
  const facts: Facts = { name, status: null, signal: null, timedOut: false, interrupted: false, launchFailed: false, cleanup: false };
  const fd = openSync(join(root, `${name}.log`), 'wx', 0o600);
  let child: ReturnType<typeof spawn> | undefined;
  let stop: (() => void) | undefined;

  const interrupt = () => { facts.interrupted = true; stop?.(); };

  process.on('SIGTERM', interrupt); process.on('SIGINT', interrupt);
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    child = spawn(command, args, { cwd: options.cwd, env: options.env, detached: true, stdio: ['ignore', fd, fd] });
    const ended = new Promise<void>(resolve => {
      child!.once('exit', (code, signal) => { facts.status = code; facts.signal = signal; resolve(); });
      child!.once('error', () => { facts.launchFailed = true; resolve(); });
    });

    if (child.pid) {
      facts.owner = { pgid: child.pid, start: stat(child.pid).start, boot: boot() };
      save(record, facts);
    }

    const interrupted = new Promise<void>(resolve => { stop = resolve;

      if (facts.interrupted) resolve(); });
    const timeout = new Promise<void>(resolve => { timer = setTimeout(() => { facts.timedOut = true; resolve(); }, options.timeoutMs); });

    await Promise.race([ended, interrupted, timeout]);

    if (timer) clearTimeout(timer);

    facts.cleanup = facts.owner ? await terminate(facts.owner) : facts.launchFailed;
    // Bounded wait for immediate-child reaping too, not inherited pipe closure.
    await Promise.race([ended, sleep(250)]);
  } catch { facts.cleanup = facts.owner ? await terminate(facts.owner) : false; }
  finally {
    if (timer) clearTimeout(timer);

    process.off('SIGTERM', interrupt); process.off('SIGINT', interrupt);
    save(record, facts); closeSync(fd);

    if (!facts.cleanup) child?.unref();
  }

  return facts;
}

export function passed(f: Facts) { return f.status === 0 && !f.signal && !f.timedOut && !f.interrupted && !f.launchFailed && f.cleanup; }

export async function cleanupProducers(root: string) {
  const registry = join(root, 'producers');
  // No registry: no supervised producer was admitted (e.g. failed bootstrap).
  let names: string[];

  try { names = readdirSync(registry); } catch (e: any) { if (e.code === 'ENOENT') names = []; else throw e; }

  let ok = true;

  for (const name of names.filter(n => n.endsWith('.json'))) {
    try {
      const path = join(registry, name), f = JSON.parse(readFileSync(path, 'utf8'));
      // Completed groups must still be empty; never signal a recycled identifier.
      const quiet = f.cleanup === true ? (!f.owner || liveMembers(f.owner).length === 0) : (f.owner ? await terminate(f.owner) : false);

      f.cleanup = quiet; save(path, f); ok = ok && quiet;
    } catch { ok = false; }
  }

  if (names.some(n => !n.endsWith('.json'))) ok = false;

  save(join(root, 'producer-quiescence.json'), { quiescent: ok });

  return ok;
}

export function requireQuiescence(root: string) {
  assert.equal(JSON.parse(readFileSync(join(root, 'producer-quiescence.json'), 'utf8')).quiescent, true, 'Producer quiescence required before sealing');

  for (const name of readdirSync(join(root, 'producers'))) {
    assert(name.endsWith('.json'));
    const f = JSON.parse(readFileSync(join(root, 'producers', name), 'utf8'));

    assert.equal(f.cleanup, true);

    if (f.owner) assert.equal(liveMembers(f.owner).length, 0);
  }
}
