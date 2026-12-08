import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bounded } from './bounded.ts';
const source = dirname(fileURLToPath(import.meta.url));
const parent = process.argv[2]; assert(parent?.startsWith('/'));
const root = mkdtempSync(join(parent, 'checks-')); mkdirSync(join(root, '.specify/workflows'), { recursive: true, mode: 0o700 });
const env = { ...process.env, HOME: root, PROOF_SOURCE: source, PROOF_CAPTURE_ARGS: join(root, 'argv.jsonl'), SPECKIT_INTEGRATION_PI_EXECUTABLE: join(source, 'capture-double.ts') };
const cli = '/var/tmp/vibe-kanban/worktrees/46e5-vd-multi-instanc/gh-agentic-workflows/.github/qrspi-spec-kit/.venv/bin/specify';
const r = await bounded(cli, ['workflow', 'run', join(source, 'packages/capture/workflow.yml'), '--json'], { cwd: root, env, ms: 20000, bytes: 1_000_000 });
writeFileSync(join(root, 'capture-run.json'), JSON.stringify(r), { mode: 0o600 });
const outcome = JSON.parse(r.stdout); assert.equal(outcome.status, 'completed', r.stderr);
const state = JSON.parse(readFileSync(join(root, '.specify/workflows/runs', outcome.run_id, 'state.json'), 'utf8'));
writeFileSync(join(root, 'state-observed.json'), JSON.stringify(state, null, 2));
const encoded = JSON.stringify(state);
assert(encoded.includes('ordinary prose'));
// Inspect actual public output records recursively, not engine scheduling fields.
const outputs: any[] = [];
function visit(v: any) { if (!v || typeof v !== 'object') return; if (v.stdout?.includes('ordinary prose')) outputs.push(v); for (const c of Object.values(v)) visit(c); }
visit(state);
assert(outputs.some(v => typeof v.stdout === 'string' && !('data' in v)), 'Prompt output is raw text');
assert(outputs.some(v => v.data?.nested?.value === 42), 'Shell JSON parses output.data');
const args = readFileSync(join(root, 'argv.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
assert(args.some(a => a.includes('-p') && !a.includes('--mode')), 'Native prompt does not request JSON mode');
const negatives: string[] = [];
for (const [name, js, ms, bytes] of [
  ['overflow', 'setInterval(()=>process.stdout.write("x".repeat(8192)),1)', 2000, 1024],
  ['deadline', 'setInterval(()=>{},1000)', 100, 1024],
] as const) {
  await assert.rejects(bounded(process.execPath, ['-e', js], { ms, bytes }), name === 'overflow' ? /overflow/ : /deadline/); negatives.push(name);
}
const controller = new AbortController(); setTimeout(() => controller.abort(), 100);
await assert.rejects(bounded(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { ms: 2000, bytes: 1024, signal: controller.signal }), /canceled/); negatives.push('cancellation');
const pidFile = join(root, 'descendant.pid');
const js = `const {spawn}=require('node:child_process');const fs=require('node:fs');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'});fs.writeFileSync(${JSON.stringify(pidFile)},String(c.pid));setInterval(()=>{},1000)`;
await assert.rejects(bounded(process.execPath, ['-e', js], { ms: 300, bytes: 1024 }), /deadline/);
const pid = Number(readFileSync(pidFile, 'utf8'));
// Linux zombie is terminated, not a live descendant. Parent init may reap later.
let live = false; try { const stat = readFileSync(`/proc/${pid}/stat`, 'utf8'); live = !stat.split(') ')[1].startsWith('Z'); } catch {}
assert(!live, 'owned descendant remains live'); negatives.push('descendant-joined-stdio-and-not-live');
writeFileSync(join(root, 'summary.json'), JSON.stringify({ root, run: outcome.run_id, outputs, args, negatives }, null, 2), { mode: 0o600 });
console.log(JSON.stringify({ root, run: outcome.run_id, negatives }));
