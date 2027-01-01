import { readFile } from 'node:fs/promises';
import { binding, type Config } from './binding.js';
import { recover } from '../../src/grouped-goal/workflows.js';

const [file, operation, goal, unitId] = process.argv.slice(2);
const config: Config = JSON.parse(await readFile(file, 'utf8'));
const b = await binding(config);

try {
  console.log(JSON.stringify({ pid: process.pid, operation, cwd: process.cwd(), home: process.env.HOME }));

  if (operation === 'recover') console.log(JSON.stringify(await recover(b.services)));
  else if (operation === 'reconcile') {
    const pass = await b.store.openPass(goal, 'caller');
    const r = await b.runtime.startRun({ workflowId: 'grouped-goal-reconcile', runId: pass.key, input: { goal }, leaseOwner: `job:${process.pid}`, maxDurationMs: 20000 });
    const retained = await b.workflowStore.loadExecution(pass.key);

    if (retained?.run.status !== 'finished') throw Error(JSON.stringify(retained?.run));

    console.log(JSON.stringify(r));
  } else if (operation === 'feature') {
    const row = (await b.store.inspect(goal, 'caller')).units.find(u => u.id === unitId)!;

    if (config.pause?.some(task => row.unit.tasks.some(t => t.id === task))) throw Error('unit intentionally held by injected dependency');

    const r = await b.runtime.startRun({ workflowId: 'grouped-feature', runId: row.binding, input: { goal, unit: row.unit }, leaseOwner: `job:${process.pid}`, maxDurationMs: 20000 });
    const retained = await b.workflowStore.loadExecution(row.binding);

    if (retained?.run.status !== 'finished') throw Error(JSON.stringify(retained?.run));

    console.log(JSON.stringify(r));
  } else throw Error('unknown operation');
} finally { await b.close(); }
