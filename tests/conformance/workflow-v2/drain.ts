import assert from 'node:assert/strict';
import { request } from 'node:http';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { serveTools } from '../../../packages/workflow-runtime/src/tools.ts';
import { AdmissionAuthority, digest, type Versioned } from '../../../packages/workflow-tools/src/admission.ts';
import { RecoveryAuthority } from '../../../packages/workflow-tools/src/recovery.ts';
import { store } from './store.ts';

export type DrainOptions = { names: string[]; removed?: string; observe?: (event: string) => void; whileWaiting?: () => Promise<void> };

export async function exerciseDrain(root: string, row: Versioned, owner: string, fence: number, evidenceName = 'drain-evidence.json', options: DrainOptions = { names: ['proof_read', 'proof_old_only'] }) {
  const services = store(join(root, 'services')), recovery = new RecoveryAuthority(new AdmissionAuthority(services), services);
  let release!: () => void, entered!: () => void;
  const held = new Promise<void>(ok => release = ok), arrival = new Promise<void>(ok => entered = ok);
  const events: any[] = [], entries: any[] = [], requests: any[] = [];

  const event = (name: string, fields = {}) => { events.push({ event: name, ...fields }); options.observe?.(name); };

  const server = await serveTools(join(root, 'tool.sock'), { async call(call) {
    await recovery.assertActive(row.value.receipt.id, owner, fence);
    entries.push({ name: call.name, callId: call.callId, execution: row.value.receipt.id, owner, fence });

    if (call.callId === 'held') { event('active-call', { callId: call.callId }); entered(); await held; event('call-finished'); }

    return { ok: true };
  } }, { names: options.names });

  async function call(name: string, id: string) {
    const status = await new Promise<number>((ok, fail) => {
      const req = request({ socketPath: server.socket, path: '/tool', method: 'POST', headers: { authorization: 'Bearer ' + server.token } }, res => { res.resume(); res.on('end', () => ok(res.statusCode!)); });

      req.on('error', fail); req.end(JSON.stringify({ name, callId: id, args: {} }));
    });

    requests.push({ name, callId: id, status });

    return status;
  }

  try {
    for (const name of options.names) assert.equal(await call(name, 'allowed-' + name), 200);
    const removed = options.removed ?? 'not_allowed';

    assert.equal(await call(removed, 'removed-name'), 400); event('narrow-name-refused', { name: removed, status: 400 });
    assert(!entries.some(entry => entry.name === removed), 'RemovedCapabilityBeforeHandler');
    const first = call('proof_read', 'held');

    await arrival;
    let drained = false; const waiting = server.quiesce().then(() => { drained = true; event('drained'); });

    event('admission-closed');
    assert.equal(await call('proof_read', 'late'), 403); event('late-refused', { status: 403 });
    assert(!drained, 'CheckpointAfterJoinAndDrain: quiesce returned with active call');
    event('waiting-observed'); await options.whileWaiting?.();
    release(); assert.equal(await first, 200); await waiting; assert(drained);
  } finally { release(); await server.close(); }

  writeFileSync(join(root, evidenceName), JSON.stringify({ events, evidenceDigest: digest(events), execution: row.value.receipt.id, owner, fence, capabilities: options.names, handlerEntries: entries, requests }, null, 2), { mode: 0o600 });

  return events;
}
