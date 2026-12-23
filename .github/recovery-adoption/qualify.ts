import assert from 'node:assert/strict';
import { mkdirSync, openSync, closeSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { verify } from './verify.ts';
const evidence = join(process.env.RUNNER_TEMP!, 'recovery-private');
mkdirSync(evidence, { recursive: true, mode: 0o700 });
const experiment = resolve('experiments/remote-composition-protocol');
const records: unknown[] = [];
function run(name: string, args: string[], extra: Record<string, string> = {}) {
  const fd = openSync(join(evidence, `${name}.log`), 'wx', 0o600);
  try {
    const result = spawnSync('pnpm', args, { cwd: experiment, env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'C.UTF-8', ...extra }, stdio: ['ignore', fd, fd], timeout: 25 * 60_000 });
    records.push({ name, status: result.status, signal: result.signal, failedToLaunch: !!result.error });
    writeFileSync(join(evidence, 'stages.json'), JSON.stringify(records));
    assert.equal(result.status, 0);
    console.log(`${name}: passed`);
  } finally { closeSync(fd); }
}
async function main() {
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), process.env.GITHUB_SHA);
  assert.equal(process.version, 'v22.23.5');
  await verify();
  const url = process.env.RECOVERY_DATABASE_URL!; assert(url);
  run('typecheck', ['typecheck']);
  run('protocol', ['test'], { MODEL_EVIDENCE: join(evidence, 'protocol') });
  run('runner', ['exec', 'tsx', 'tests/runner/integration.ts'], { GROUPED_PG_URL: url, GROUPED_EVIDENCE: join(evidence, 'runner') });
  const runner = JSON.parse(readFileSync(join(evidence, 'runner/summary.json'), 'utf8'));
  assert.equal(runner.ok, true); assert.equal(runner.count, 23); assert.equal(runner.processes, 43);
  run('factory', ['exec', 'tsx', 'tests/factory/integration.ts'], { FACTORY_PG_URL: url, FACTORY_EVIDENCE: join(evidence, 'factory') });
  const factory = JSON.parse(readFileSync(join(evidence, 'factory/summary.json'), 'utf8'));
  assert.equal(factory.ok, true); assert.equal(factory.count, 30); assert.equal(factory.store, 'native PostgreSQL');
  run('lifecycle-contracts', ['test:lifecycle:contracts']);
  const lifecycle = JSON.parse(readFileSync(join(evidence, 'lifecycle-contracts.log'), 'utf8').trim().split('\n').at(-1)!);
  assert.equal(lifecycle.count, 4);
  writeFileSync(join(evidence, 'qualification.json'), JSON.stringify({ ok: true, runnerScenarios: 23, freshWorkers: 43, factoryChecks: 30, lifecycleContracts: 4 }));
}
main().catch(() => { console.error('Bounded qualification failed; inspect private evidence.'); process.exitCode = 1; });
