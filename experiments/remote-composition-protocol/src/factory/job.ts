import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { createFactoryRuntime, feature, parentInput } from './example-workflow.js';
import { scriptedHost } from '../../tests/factory/scripted-agent.js';

const runtime = createFactoryRuntime(scriptedHost);

import { calls, rpc, store } from './protocol.js';

const [op, id, arg] = process.argv.slice(2);
const leaseOwner = `factory-job:${process.pid}:${randomUUID()}`;
const options = { leaseOwner, maxDurationMs: 10000 };

console.log(JSON.stringify({ kind: 'job', pid: process.pid, op, id }));

if (op === 'start') {
  const input = parentInput.parse(JSON.parse(arg));

  console.log(JSON.stringify(await runtime.startRun({ workflowId: 'factory-delivery', runId: id, input, ...options })));
} else if (op === 'child') {
  const row = (await calls()).find(row => row.id === id);

  if (!row || row.ref !== `${feature.id}@${feature.version}`) throw Error('Unadmitted or unknown workflow');

  const input = feature.input.parse(row.input);
  const previous = await store.loadExecution(id);

  if (previous?.run.waitingFor?.signalName === 'human-answer') {
    await runtime.deliverSignal({ runId: id, signalId: 'human:1', name: 'human-answer', payload: { answer: input.script.answer }, ...options });
  } else await runtime.startRun({ workflowId: feature.id, runId: id, input, ...options });

  const run = (await store.loadExecution(id))!.run;

  if (process.env.FACTORY_MUTATION !== 'omit-result-retention' && (run.status === 'finished' || run.status === 'errored')) await rpc('/result', { id,
    outcome: run.status === 'finished' ? { kind: 'ok', value: feature.output.parse(run.output) } : { kind: 'failed', error: { message: run.error?.message ?? 'Child failed' } } });
} else if (op === 'returns') {
  for (let pass = 0; pass < 3; pass++) for (const row of await calls()) {
    if (!row.outcome) continue;

    const parent = await store.loadExecution(row.parent);

    if (parent?.run.waitingFor?.signalName !== `returned:${row.id}`) continue;

    if (process.env.FACTORY_MUTATION === 'drop-early-result' && row.call_key === 'B') continue;

    await runtime.deliverSignal({ runId: row.parent, signalId: `result:${row.id}`, name: `returned:${row.id}`, payload: { callId: row.id }, ...options });
  }
} else if (op === 'notify') {
  const parent = await store.loadExecution(id);

  if (parent?.run.waitingFor?.signalName === 'notify-permission') await runtime.deliverSignal({ runId: id, signalId: 'notify:1', name: 'notify-permission', payload: {}, ...options });
} else throw Error('Unknown operation');

console.log(JSON.stringify({ ok: true }));
