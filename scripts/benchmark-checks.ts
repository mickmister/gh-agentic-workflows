import { spawnSync } from 'node:child_process';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const cases = [
  { name: 'tools:tsc', cwd: 'packages/workflow-tools', command: ['npm', 'run', 'check:tsc'] },
  { name: 'tools:vp', cwd: 'packages/workflow-tools', command: ['npm', 'run', 'check'] },
  { name: 'hosted:tsc', cwd: '.', command: ['node_modules/.bin/tsc', '--noEmit', '-p', 'tsconfig.runtime.json'] },
  { name: 'hosted:vp', cwd: '.', command: ['npm', 'run', 'check:runtime'] },
  { name: 'repository:lint', cwd: '.', command: ['npm', 'run', 'lint'] },
];
// One process at a time. First run is recorded separately; no task-result cache.
const runs = 3;
const results = cases.map((entry) => ({ ...entry, samples: [] as number[], statuses: [] as (number | string)[] }));

for (let run = 0; run < runs; run++) {
  for (const entry of results) {
    const start = performance.now();
    const result = spawnSync(entry.command[0], entry.command.slice(1), {
      cwd: new URL(entry.cwd + '/', new URL('../', import.meta.url)),
      encoding: 'utf8', timeout: 60_000, maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, CI: '1' },
    });

    entry.samples.push(Math.round(performance.now() - start));
    entry.statuses.push(result.error?.message ?? result.signal ?? result.status ?? 'unknown');
    console.error(`${entry.name} run ${run + 1}: ${entry.samples.at(-1)} ms, status ${entry.statuses.at(-1)}`);

    if (result.error || result.signal || result.status !== 0) console.error(result.stdout, result.stderr);
  }
}

console.log(JSON.stringify({ node: process.version, cpu: cpus()[0]?.model, root, runs, results: results.map((entry) => ({
  ...entry, medianMs: [...entry.samples].sort((a, b) => a - b)[1],
  })) }, null, 2));

if (results.some((entry) => entry.statuses.some((status) => status !== 0))) process.exitCode = 1;
