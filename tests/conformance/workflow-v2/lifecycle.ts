import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bounded } from './bounded.ts';
import { cli } from './inventory.ts';
import { assertTermination } from './restore-check.ts';

const source = dirname(fileURLToPath(import.meta.url)), parent = process.argv[2];

assert(parent?.startsWith('/'));
const root = mkdtempSync(join(parent, 'lifecycle-')); const results: any[] = [];

function identity(pid: number) { try { const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');

    return { start: fields[19], live: fields[0] !== 'Z' }; } catch { return null; } }

for (const mode of ['normal', 'outer-first', 'forced-adapter', 'partial', 'escape']) {
  const dir = join(root, mode);

  mkdirSync(join(dir, '.specify/workflows'), { recursive: true, mode: 0o700 });
  const file = join(dir, 'workflow.yml');

  writeFileSync(file, `schema_version: '1.0'\nworkflow: {id: lifecycle-proof, name: Lifecycle, version: 0.0.1}\nsteps:\n  - id: topology\n    type: shell\n    strict: true\n    timeout: 8\n    run: 'node --experimental-strip-types "${join(source, 'lifecycle-adapter.ts')}"'\n`);
  const env = { ...process.env, HOME: dir, PROOF_LIFE_ROOT: dir, PROOF_LIFE_MODE: mode };
  const records = () => existsSync(join(dir, 'pids.jsonl')) ? readFileSync(join(dir, 'pids.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  const controller = new AbortController();
  let intervention: ReturnType<typeof setInterval> | undefined;

  if (mode === 'forced-adapter' || mode === 'partial') intervention = setInterval(() => {
    const rows = records();

    if (!rows.some(row => row.kind === 'owned')) return;

    clearInterval(intervention);

    if (mode === 'partial') controller.abort();
    else { const adapter = rows.find(row => row.kind === 'adapter');

      if (identity(adapter.pid)?.start === adapter.start) process.kill(adapter.pid, 'SIGKILL'); }
  }, 20);

  const started = Date.now(); let failure = '', result: any;

  try {
    result = await bounded(cli, ['workflow', 'run', file, '--json'], { cwd: dir, env, ms: mode === 'normal' ? 5000 : 1500, bytes: 200000, cleanupMs: 500, signal: controller.signal });
    assert.equal(JSON.parse(result.stdout).status, 'failed', 'Native shell must not report completion');
  } catch (error) { failure = String(error); assert.match(failure, /inner deadline|canceled|UnsupportedContainment/); }
  finally {
    clearInterval(intervention);
    const rows = records();
    const deadline = Date.now() + 500;

    while (Date.now() < deadline && rows.some(row => identity(row.pid)?.live)) await new Promise(ok => setTimeout(ok, 20));
    const survivors = rows.filter(row => { const actual = identity(row.pid);

      return actual !== null && actual.start === row.start && actual.live; });

    results.push({ mode, elapsedMs: Date.now() - started, result, failure, pids: rows, survivors, restoration: survivors.length || /UnsupportedContainment/.test(failure) ? 'REFUSE: termination not established' : 'local owned-tree termination observed' });

    // Unconditional fixture cleanup, PID start identity protects unrelated PIDs.
    for (const row of rows) if (identity(row.pid)?.start === row.start) try { process.kill(row.pid, 'SIGKILL'); } catch {}

    if (mode !== 'escape') {
      assert.equal(survivors.length, 0, 'OwnedTreeTermination');
      assertTermination({ processClosed: true, liveDescendants: survivors.length, cleanupDeadlineExceeded: /UnsupportedContainment/.test(failure) });
    }
    else {
      assert(survivors.some(row => row.kind === 'escaped'), 'Escape fixture must expose unsupported containment');
      assert.match(failure, /inner deadline|UnsupportedContainment/);
      assert.throws(() => assertTermination({ processClosed: true, liveDescendants: survivors.length, cleanupDeadlineExceeded: false }), /UnsupportedContainment/);
    }

    assert(Date.now() - started < 7000, 'BoundedFailure: inherited pipes hung entire call');
  }
}

// Direct inherited-pipe escape qualifies bounded()'s cleanup deadline itself.
const pipeRoot = join(root, 'direct-escaped-pipe');

mkdirSync(pipeRoot);
let pipeFailure = '';

try { await bounded(process.execPath, ['--experimental-strip-types', join(source, 'lifecycle-child.ts'), pipeRoot, 'escape'], { ms: 200, bytes: 10000, cleanupMs: 300 }); }
catch (error) { pipeFailure = String(error); }
finally {
  const rows = readFileSync(join(pipeRoot, 'pids.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));

  for (const row of rows) if (identity(row.pid)?.start === row.start) try { process.kill(row.pid, 'SIGKILL'); } catch {}
}

assert.match(pipeFailure, /UnsupportedContainment/);
writeFileSync(join(root, 'summary.json'), JSON.stringify({ root, results, pipeFailure }, null, 2), { mode: 0o600 }); console.log(JSON.stringify({ root, results: results.map(({ mode, failure, elapsedMs, restoration }) => ({ mode, failure, elapsedMs, restoration })) }));
