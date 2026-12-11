import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertEvidence, hosts } from './evidence.ts';
import type { Phase, Proof } from './evidence.ts';
import type { MainProof } from './evidence.ts';

const phases = Object.keys(hosts) as Phase[];
const proof = { daemon: '123:456' } as Proof;
for (const [index, phase] of phases.entries()) {
  proof[phase] = { host: hosts[phase], pid: 10 + index, started: 100000 + index * 10000,
    ended: 101000 + index * 10000, address: `192.0.2.${index + 1}` };
}
function events() {
  return phases.map((phase) => ({ timestamp: new Date(proof[phase].started).toISOString(),
    event_type: 'connection_blocked', blocked: false, would_deny: true,
    pid: proof[phase].pid, dst_ip: proof[phase].address, dst_port: 443 }));
}
function jsonl(rows: unknown[]) { return rows.map((row) => JSON.stringify(row)).join('\n') + '\n'; }

test('correlates audit-mode would-deny records without hostname enrichment', () => {
  assertEvidence(jsonl(events()), proof);
});
test('accepts allowed records and a partial live trailing record', () => {
  const rows = events().map((row) => ({ ...row, event_type: 'connection_allowed', would_deny: false }));
  assertEvidence(jsonl(rows) + '{"timestamp":', proof);
});
for (const [label, change] of Object.entries({
  'unrelated PID': { pid: 999 }, 'unrelated IP': { dst_ip: '192.0.2.99' },
  'wrong hostname': { dst_hostname: 'unrelated.example' }, 'wrong port': { dst_port: 80 },
  'existing connection': { event_type: 'existing_connection' },
  'step marker': { event_type: 'step_boundary' }, 'actual block': { blocked: true },
  'outside time window': { timestamp: new Date(0).toISOString() },
})) {
  test(`rejects ${label} as post evidence`, () => {
    const rows = events();
    Object.assign(rows[2], change);
    assert.throws(() => assertEvidence(jsonl(rows), proof), /Missing post/);
  });
}
test('rejects empty audit, missing phases, invalid complete JSON and wrong phase ordering', () => {
  assert.throws(() => assertEvidence('', proof), /Missing pre/);
  assert.throws(() => assertEvidence(jsonl(events().slice(1)), proof), /Missing pre/);
  assert.throws(() => assertEvidence('not json\n', proof), /Invalid audit/);
  const reversed = structuredClone(proof);
  reversed.pre.ended = reversed.main.started + 1;
  assert.throws(() => assertEvidence(jsonl(events()), reversed), /phase ordering/);
});

const regular: MainProof = { startup: 'main', beforeMain: 'absent', supported: 'active',
  outputPid: 123, daemon: proof.daemon, main: proof.main, post: proof.post };
test('regular action requires only subsequent main/post traffic, not retroactive pre coverage', () => {
  assertEvidence(jsonl(events().slice(1)), regular);
  assert.throws(() => assertEvidence(jsonl(events().slice(1, 2)), regular), /Missing post/);
});
test('regular action rejects missing before-main proof and mismatched actual outputs', () => {
  for (const change of [{ beforeMain: 'present' }, { supported: 'inactive' }, { outputPid: 999 }, { startup: 'other' }]) {
    assert.throws(() => assertEvidence(jsonl(events()), { ...regular, ...change } as MainProof), /startup\/output/);
  }
});
test('compact regular proof remains valid JSON when GitHub masks literal true', () => {
  const masked = JSON.stringify(regular).replaceAll('true', '***');
  assertEvidence(jsonl(events()), JSON.parse(masked));
});
