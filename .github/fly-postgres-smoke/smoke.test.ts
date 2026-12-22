import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configuration, identity, ProofError, safeCode, writeProof, readAndDeleteProof, waitForDatabase, table } from './proof.ts';
import { startProcess, processEnvironment, verifyArchive } from './runtime.ts';

const env = {
  FLY_API_TOKEN: 'synthetic-token', FLY_MPG_CLUSTER_ID: 'synthetic-cluster',
  WORKFLOW_DATABASE_URL: 'postgresql://test%40user:test%3Apassword@db.example.test/proof%20db?application_name=original',
  GITHUB_REPOSITORY: 'example/repo', GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '2', GITHUB_SHA: 'a'.repeat(40),
};
test('direct and localhost URLs route exclusively through proxy, preserving credentials/options', () => {
  for (const hostname of ['db.example.test', 'localhost']) {
    const url = new URL(env.WORKFLOW_DATABASE_URL); url.hostname = hostname;
    const { database } = configuration({ ...env, WORKFLOW_DATABASE_URL: url.toString() });
    assert.equal(database.host, '127.0.0.1'); assert.equal(database.port, '16380');
    assert.equal(database.user, 'test@user'); assert.equal(database.password, 'test:password');
    assert.equal(database.database, 'proof db');
    assert.equal(database.ssl.servername, hostname);
    assert.notEqual(database.ssl.rejectUnauthorized, false);
    assert.equal(database.application_name, 'original');
    assert.equal(database.lock_timeout, 3000); assert.equal(database.statement_timeout, 5000);
  }
});
test('explicit TLS settings are not silently changed; endpoint overrides rejected', () => {
  for (const mode of ['disable', 'verify-full', 'require', 'no-verify']) {
    const database = configuration({ ...env, WORKFLOW_DATABASE_URL: env.WORKFLOW_DATABASE_URL + '&sslmode=' + mode }).database;
    assert.equal(database.sslmode, mode);
    if (mode === 'disable') assert.equal(database.ssl, false);
    if (mode === 'no-verify') assert.equal(database.ssl.rejectUnauthorized, false);
  }
  for (const setting of ['host=elsewhere', 'port=9999', 'connectionString=other']) {
    assert.throws(() => configuration({ ...env, WORKFLOW_DATABASE_URL: env.WORKFLOW_DATABASE_URL + '&' + setting }), /CONFIG_ENDPOINT_OVERRIDE/);
  }
  assert.throws(() => configuration({ ...env, FLY_MPG_CLUSTER_ID: '' }), /CONFIG_REQUIRED/);
  assert.throws(() => configuration({ ...env, WORKFLOW_DATABASE_URL: 'secret malformed URL' }), /CONFIG_DATABASE_URL/);
});
test('identity binds repository, run, attempt and source SHA deterministically', () => {
  const proof = identity(env);
  assert.deepEqual(identity({ ...env }), proof);
  for (const [key, value] of Object.entries({ GITHUB_REPOSITORY: 'other/repo', GITHUB_RUN_ID: '124', GITHUB_RUN_ATTEMPT: '3', GITHUB_SHA: 'b'.repeat(40) })) {
    assert.notEqual(identity({ ...env, [key]: value }).payload, proof.payload);
  }
  assert.equal(proof.key, 'example/repo:123:2');
});
test('diagnostics never echo arbitrary exception content or supplied codes', () => {
  for (const error of [new Error(env.WORKFLOW_DATABASE_URL), { code: env.FLY_API_TOKEN }, { message: env.FLY_MPG_CLUSTER_ID }, null]) {
    assert.equal(safeCode(error), 'UNCLASSIFIED');
  }
  assert.equal(safeCode({ code: '28P01', message: env.WORKFLOW_DATABASE_URL }), '28P01');
  assert.equal(safeCode(new ProofError('PAYLOAD_MISMATCH')), 'PAYLOAD_MISMATCH');
});

// A tiny transactional storage seam models rollback independently of SQL construction.
function storage(initial: any[] = []) {
  const rows = new Map(initial.map(row => [row.proof_key, row]));
  const calls: { text: string; values?: unknown[] }[] = [];
  let snapshot: Map<string, any> | undefined;
  const db = { async query(text: string, values?: unknown[]) {
    calls.push({ text, values });
    const [key, sha, payload] = values || [];
    if (text === 'BEGIN') snapshot = new Map(rows);
    else if (text === 'ROLLBACK') { rows.clear(); for (const [k, v] of snapshot!) rows.set(k, v); }
    else if (text.startsWith('INSERT')) {
      if (rows.has(key as string)) throw Object.assign(new Error('duplicate'), { code: '23505' });
      const row = { proof_key: key, source_sha: sha, payload }; rows.set(key as string, row); return { rows: [row] };
    } else if (text.startsWith('SELECT')) return { rows: rows.has(key as string) ? [rows.get(key as string)] : [] };
    else if (text.startsWith('DELETE')) {
      const row = rows.get(key as string);
      if (row?.source_sha === sha && row?.payload === payload) { rows.delete(key as string); return { rows: [row] }; }
      return { rows: [] };
    }
    return { rows: [] };
  } };
  return { db, rows, calls };
}
const proof = identity(env);
const row = { proof_key: proof.key, source_sha: proof.sha, payload: proof.payload };
test('writer inserts once with parameterized run-bound data and no broad cleanup', async () => {
  const store = storage(); await writeProof(store.db, proof);
  assert.deepEqual(store.rows.get(proof.key), row);
  await assert.rejects(writeProof(store.db, proof), { code: '23505' });
  const insert = store.calls.find(call => call.text.startsWith('INSERT'))!;
  assert.deepEqual(insert.values, [proof.key, proof.sha, proof.payload]);
  assert.ok(!insert.text.includes(proof.key));
  assert.ok(store.calls[0].text.startsWith('CREATE SCHEMA IF NOT EXISTS'));
  assert.ok(store.calls[1].text.includes('CREATE TABLE IF NOT EXISTS ' + table));
});
test('reader verifies exact payload before narrowly deleting; unrelated row survives', async () => {
  const other = { ...row, proof_key: 'other/repo:1:1' };
  const store = storage([row, other]); await readAndDeleteProof(store.db, proof);
  assert.deepEqual([...store.rows.values()], [other]);
  assert.equal(store.calls.at(-1)?.text, 'COMMIT');
  const deletion = store.calls.find(call => call.text.startsWith('DELETE'))!;
  assert.match(deletion.text, /WHERE proof_key = \$1 AND source_sha = \$2 AND payload = \$3/);
  assert.deepEqual(deletion.values, [proof.key, proof.sha, proof.payload]);
});
test('missing, stale SHA and altered payload fail without deletion, retaining rows', async () => {
  for (const rows of [[], [{ ...row, source_sha: 'b'.repeat(40) }], [{ ...row, payload: 'stale' }]]) {
    const store = storage(rows); await assert.rejects(readAndDeleteProof(store.db, proof), /PAYLOAD_MISMATCH/);
    assert.deepEqual([...store.rows.values()], rows);
    assert.ok(!store.calls.some(call => call.text.startsWith('DELETE')));
    assert.equal(store.calls.at(-1)?.text, 'ROLLBACK');
  }
});
test('deletion error rolls back and keeps proof row', async () => {
  const store = storage([row]);
  const db = { async query(text: string, values?: unknown[]) {
    const result = await store.db.query(text, values);
    if (text.startsWith('DELETE')) throw new Error('synthetic failure');
    return result;
  } };
  await assert.rejects(readAndDeleteProof(db, proof));
  assert.deepEqual(store.rows.get(proof.key), row);
});
test('readiness requires successful query, closes failed clients, retries finitely', async () => {
  let created = 0, ended = 0, paused = 0;
  const create = () => {
    const n = ++created;
    return { async connect() {}, async query() { if (n < 3) throw new Error('not ready'); return { rows: [{ ready: 1 }] }; }, async end() { ended++; } };
  };
  const client = await waitForDatabase(create, () => true, async () => { paused++; }, 3);
  assert.equal(created, 3); assert.equal(ended, 2); assert.equal(paused, 2); await client.end();
  await assert.rejects(waitForDatabase(create, () => false, async () => {}), /PROXY_EXITED/);
  let failures = 0;
  await assert.rejects(waitForDatabase(() => ({ async connect() { failures++; throw new Error('offline'); }, async query() { return { rows: [] }; }, async end() {} }), () => true, async () => {}, 2));
  assert.equal(failures, 2);
});
test('archive mismatch fails closed before extraction', () => {
  assert.throws(() => verifyArchive(Buffer.from('not a release')), /ARCHIVE_CHECKSUM/);
});
test('process seam detects early exit, bounds execution, and stops/reaps child', async () => {
  const isolated = processEnvironment('/synthetic-home');
  assert.equal(isolated.FLY_API_TOKEN, undefined); assert.equal(isolated.WORKFLOW_DATABASE_URL, undefined);
  const early = startProcess(process.execPath, ['-e', 'process.exit(7)'], isolated);
  assert.equal((await early.wait(3000)).code, 7); assert.equal(early.alive(), false); await early.stop();
  const running = startProcess(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], isolated);
  await assert.rejects(running.wait(20), /PROCESS_TIMEOUT/); await running.stop(); assert.equal(running.alive(), false);
});
