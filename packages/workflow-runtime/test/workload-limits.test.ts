import { modelPolicy } from '../src/pi.ts';
import { remoteExecutionSettings } from '../../workflow-tools/src/remote-contract.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { agentTurnProcess } from '../src/agent-turn-process.ts';
import { retainedCommand, evidenceWindow } from '../src/retained-command.ts';
import { serveTools } from '../src/tools.ts';
import { AgentResult } from '../../workflow-tools/src/agent-result.ts';

test('large operator metadata and caller durations retain shape validation without short quotas', () => {
  const profiles = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`model-${i}`, { reasoning: false, contextWindow: 1000000, maxTokens: 900000 }]));
  const configuration = JSON.stringify(profiles);

  assert(Buffer.byteLength(configuration) > 64000);
  assert.equal(modelPolicy('model-1999', configuration).definition.maxTokens, 900000);
  for (const timeoutSeconds of [1, 0.5, 22000, 2147480]) assert.equal(remoteExecutionSettings.parse({ model: 'fixture', timeoutSeconds, sources: [] }).timeoutSeconds, timeoutSeconds);
  for (const timeoutSeconds of [0, -1, Infinity, NaN, 2147481]) assert.equal(remoteExecutionSettings.safeParse({ model: 'fixture', timeoutSeconds, sources: [] }).success, false);
});
test('production turn spools >1MB commentary without a volume failure; command/check streams remain complete', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workload-'));

  try {
    const result = await agentTurnProcess(['-e', "process.stdout.write('x'.repeat(1300000));process.stderr.write('y'.repeat(1500000))"], {
      cwd: root, env: {}, signal: new AbortController().signal, deadline: Date.now() + 10000, bytes: 1000000, prompt: '',
    });

    assert.equal((await readFile(result.logs!.stdout)).length, 1300000);
    assert.equal((await readFile(result.logs!.stderr)).length, 1500000);
    assert(result.stdout.length <= 24000);
    const command = await retainedCommand(process.execPath, ['-e', "setTimeout(()=>{process.stdout.write('z'.repeat(1100000));process.stderr.write('complete')},100)"], { logs: root });
    let exact = '', offset = 0;

    do { const page = evidenceWindow(command.stdout, { offset });

      exact += page.text;

      if (page.next === null) break;

      offset = page.next; } while (offset < command.stdout.length);

    assert.equal(exact, 'z'.repeat(1100000)); assert.equal(command.stderr, 'complete'); assert(command.durationMs >= 100);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('authenticated production tool bridge and sealed result accept requests/results beyond former envelopes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workload-tool-'));
  let sealed: any;
  const payload = { summary: '界'.repeat(200000) };
  const protocol = new AgentResult({ invocation: 'i', session: 's', occurrence: 'o', contextDigest: 'a'.repeat(64), schemaDigest: 'b'.repeat(64) }, {
    async read() { return sealed; }, async write(value) { sealed = value; },
  }, () => {}, new AbortController().signal);
  const bridge = await serveTools(join(root, 'tool.sock'), { async call(call) { const receipt = await protocol.submit(call.args);

      return { receipt, payload }; } }, { names: ['agent_result_submit'] });

  try {
    const body = JSON.stringify({ name: 'agent_result_submit', callId: 'large', args: { key: 'primary', payload } });
    const value = await new Promise<any>((resolve, reject) => {
      const req = request({ socketPath: bridge.socket, path: '/tool', method: 'POST', headers: { authorization: `Bearer ${bridge.token}` } }, res => {
        const chunks: Buffer[] = [];

        res.on('data', part => chunks.push(part)); res.on('end', () => resolve(JSON.parse(Buffer.concat(chunks).toString())));
      });

      req.on('error', reject); req.end(body);
    });

    assert.deepEqual(value.value.payload, payload); assert.deepEqual((await protocol.read())!.payload, payload);
    assert.deepEqual(await protocol.submit({ key: 'primary', payload }), value.value.receipt);
    await assert.rejects(protocol.submit({ key: 'primary', payload: { changed: true } }));
  } finally { await bridge.close(); await rm(root, { recursive: true, force: true }); }
});
