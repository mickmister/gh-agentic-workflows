// Bounded sequential action-labelled graph replay over the actual factory CLI.
// Not official fizzbee-mbt-server; not fine-grained concurrent linearizability.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { check, digest, qualify } from './check.ts';
import { parseGraph, edgeCover, project } from './graph.ts';
import { replayPause } from './pause-bridge.ts';

const here = dirname(fileURLToPath(import.meta.url));
const [subjectArg, toolArg, outputArg, contractArg] = process.argv.slice(2);

assert(subjectArg && toolArg && outputArg && contractArg, 'Usage: bridge.ts SUBJECT_PATH TOOL_ROOT PRIVATE_OUTPUT CONTRACT_JSON');
const subject = resolve(subjectArg), root = resolve(toolArg), output = resolve(outputArg);
const contract = JSON.parse(readFileSync(resolve(contractArg), 'utf8'));

assert.equal(contract.version, 1); assert(contract.command.at(-1).endsWith('model-subject.ts'));
const cwd = resolve(here, '..');
const deadline = Date.now() + Number(process.env.MODEL_SUBJECT_WAIT_MS ?? 0);

while (!existsSync(subject) && Date.now() < deadline) await new Promise(r => setTimeout(r, 500));
assert(existsSync(subject), 'ActualFactorySubjectRequired');
mkdirSync(output, { recursive: true });
const summary = check(root, join(output, 'checked'));
const row = summary.results.find(x => x.name === 'positive')!;

assert.equal(row.modelSha256, digest(join(here, 'RemoteProtocol.fizz')), 'FreshModelHash');
assert.equal(summary.lockSha256, qualify(root), 'FreshToolHash');
const graphPath = join(output, 'checked/positive/graph/graph.dot');

assert.equal(digest(graphPath), row.graphSha256, 'FreshGraphHash');
const graph = parseGraph(readFileSync(graphPath, 'utf8')); const traces = edgeCover(graph);
const logPath = join(output, 'replay.jsonl');

writeFileSync(logPath, '');
const records: any[] = []; const exercised = new Set<string>(); const covered = new Set<string>();

async function replay(mutation: boolean) {
  const child = spawn(contract.command[0], [...contract.command.slice(1, -1), relative(cwd, subject)], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  let seq = 0; let stderr = '';

  child.stderr.on('data', b => { stderr += b; });
  const waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  const lines = createInterface({ input: child.stdout });
  let fatal: Error | undefined;

  lines.on('line', line => { try { const v = JSON.parse(line); const w = waiting.get(v.id);

      assert(w, 'UnexpectedSubjectFrame'); waiting.delete(v.id); w.resolve(v); } catch (e) { fatal = e as Error; for (const w of waiting.values()) w.reject(fatal); } });
  child.on('exit', (code, signal) => { for (const w of waiting.values()) w.reject(Error(`SubjectExited:${code}:${signal}:${stderr}`)); });

  async function request(operation: string, scenario?: unknown) {
    if (fatal) throw fatal;

    const id = ++seq;
    let timer: ReturnType<typeof setTimeout>;
    const result = await Promise.race([
      new Promise<any>((resolve, reject) => { waiting.set(id, { resolve, reject }); child.stdin.write(JSON.stringify({ id, operation, ...(scenario ? { scenario } : {}) }) + '\n'); }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error(`SubjectTimeout:${operation}`)), 90000); }),
    ]).finally(() => clearTimeout(timer!));

    assert.equal(result.ok, true, `ActualSubjectAction:${operation}:${result.error}`);
    records.push({ mutation, operation, snapshot: result.snapshot });

    return result.snapshot;
  }

  try {
    // This defect is in actual factory/job.ts result delivery, not the observer.
    // Scenario data enables the existing first-party TS mutation; snapshots are unmodified.
    const selected = mutation ? traces.slice(0, 1) : traces;
    const phase = { output: { qualified: true, note: 'model-selected success' }, calls: [{ name: 'evidence_read', args: { resource: 'task-source' } }] };
    const faultyScenario = { A: { implement: phase, review: phase }, B: { implement: phase, review: phase }, mutation: 'drop-early-result' };

    for (const [traceIndex, trace] of selected.entries()) {
      assert.deepEqual(project(await request('reset', mutation ? faultyScenario : undefined)), graph.states.get(graph.root), 'InitialStateMatchesNativeModel');
      let current = graph.root;

      for (const edge of trace) {
        assert.equal(edge.from, current, 'CausalEdgeContinuity');
        const actual = project(await request(edge.action));

        try { assert.deepEqual(actual, graph.states.get(edge.to), `GraphTransition:${edge.action}:trace=${traceIndex}`); }
        catch (e) { if (mutation && edge.action === 'deliverReturns') return { rejected: true, property: `GraphTransition:${edge.action}`, traceIndex, defect: 'actual src/factory/job.ts drop-early-result' };

          throw e; }

        current = edge.to;

        if (!mutation) { exercised.add(edge.action); covered.add(`${edge.from}:${edge.action}:${edge.to}`); }
      }

      assert(graph.states.get(current)!.finished, 'TraceCompleted');
    }

    assert(!mutation, 'TypeScriptLostResultMustFail');

    return { rejected: false };
  } finally {
    if (child.exitCode === null && !fatal) { try { await request('close'); } catch {} }

    child.stdin.end();
    const exited = await Promise.race([new Promise<boolean>(r => child.once('exit', () => r(true))), new Promise<boolean>(r => setTimeout(() => r(false), 3000))]);

    if (!exited && child.exitCode === null) child.kill('SIGTERM');

    writeFileSync(join(output, mutation ? 'negative-subject.stderr' : 'positive-subject.stderr'), stderr);
    lines.close();
  }
}

try {
  await replay(false);
  assert.deepEqual([...exercised].sort(), ['startParent','runChildA','runChildB','deliverReturns','retryNotification'].sort(), 'AllSelectedActionsExercised');
  assert.equal(covered.size, graph.edges.length, 'EveryNativeGraphEdgeExecuted');
  const negative = await replay(true);

  assert(negative.rejected, 'TypeScriptNegativeControl');
  const result = { scope: 'bounded sequential coarse-action labelled native transition replay', traces: traces.length, actions: records.filter(r => !r.mutation && !['reset','close'].includes(r.operation)).length, edgesCovered: covered.size, graphEdges: graph.edges.length, states: graph.states.size, exercised: [...exercised], negative, subjectSha256: digest(subject), contractSha256: digest(resolve(contractArg)), graphSha256: row.graphSha256, modelSha256: row.modelSha256, lockSha256: summary.lockSha256 };

  writeFileSync(join(output, 'result.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result, null, 2));
  const pauseRow = summary.results.find(x => x.name === 'pause-positive')!;
  const pauseGraph = join(output, 'checked/pause-positive/graph/graph.dot');

  assert.equal(pauseRow.modelSha256, digest(join(here, 'PauseRetry.fizz')), 'FreshPauseModelHash');
  assert.equal(digest(pauseGraph), pauseRow.graphSha256, 'FreshPauseGraphHash');
  console.log(JSON.stringify(await replayPause(pauseGraph, join(output, 'pause-replay')), null, 2));
} finally { writeFileSync(logPath, records.map(r => JSON.stringify(r)).join('\n') + '\n'); }
