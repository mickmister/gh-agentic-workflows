import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { S3Client } from '@aws-sdk/client-s3';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { createHostContextFactory, type Deployment, type ExecutionBinding } from '../src/host.ts';
import { R2ExecutionRecords } from '../src/r2-records.ts';
import { AdmissionAuthority, decodeRecord, encodeRecord, type Admission } from '../src/admission.ts';
import { invoke } from '../src/definitions.ts';
import { call } from '../src/cli.ts';
import { createPiTools } from '../src/pi.ts';
import { createMcpServer } from '../src/mcp.ts';
import { bindActionsExecution } from '../src/actions-binding.ts';

const sha = 'a'.repeat(40);
const pin = { repository: 'owner/runtime', commit: sha, path: 'workflows/demo.yml' };
const deployment: Deployment = { provenance: { runtime: pin, deployment: pin, sources: [] }, closure: [],
  workflows: [{ descriptor: { id: 'demo', title: 'Demo', definition: pin, inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    capabilities: [], effects: 'read', qualification: [] }, definitionText: '', resources: [] }] };
const input = { workspace: 'one', key: 'stable', workflow: 'demo', input: { task: 'test' } };

/** Actual released S3 SDK against a tiny local HTTP conditional-object fixture.
 * Not evidence of R2 provider behavior, permissions or credentials.
 */
async function transport() {
  const objects = new Map<string, { body: string; etag: string }>(); let sequence = 0;
  let lost = false, missing = false;
  const server = createServer(async (req, res) => {
    const key = req.url!.split('?')[0]; const prior = objects.get(key);
    if (req.method === 'GET') {
      if (!prior) { res.writeHead(404, { 'content-type': 'application/xml' }); res.end('<Error><Code>NoSuchKey</Code></Error>'); return; }
      res.writeHead(200, { etag: prior.etag, 'content-length': Buffer.byteLength(prior.body) }); res.end(prior.body); return;
    }
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    if (req.headers['if-none-match'] === '*' ? !!prior : req.headers['if-match'] !== prior?.etag) {
      res.writeHead(412, { 'content-type': 'application/xml' }); res.end('<Error><Code>PreconditionFailed</Code></Error>'); return;
    }
    const etag = '"opaque-' + ++sequence + '"';
    objects.set(key, { body: Buffer.concat(chunks).toString(), etag });
    if (lost) { lost = false; req.socket.destroy(); return; }
    res.writeHead(200, missing ? {} : { etag }); res.end();
  });
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
  const endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const client = () => new S3Client({ endpoint, region: 'auto', forcePathStyle: true, maxAttempts: 1,
    credentials: { accessKeyId: 'fixture', secretAccessKey: 'fixture' }, requestChecksumCalculation: 'WHEN_REQUIRED' });
  const clients: S3Client[] = [];
  return { objects, lose: () => { lost = true; }, missing: () => { missing = true; },
    records() { const c = client(); clients.push(c); return new R2ExecutionRecords(c, 'fixture', 'installation'); },
    async close() { for (const c of clients) c.destroy(); await new Promise<void>((ok, fail) => server.close(e => e ? fail(e) : ok())); } };
}
function factory(records: R2ExecutionRecords, execution: ExecutionBinding, extra = {}) {
  return createHostContextFactory({ actor: 'github:1', workspace: 'one', deployment, records, execution, async authorize() {}, ...extra });
}
const ctx = (f: ReturnType<typeof factory>, signal = new AbortController().signal) => f('call', signal);

test('independent SDK callers and actual CLI/Pi/MCP paths share one conditional effect', { timeout: 10000 }, async () => {
  const wire = await transport(); let effects = 0;
  const execution: ExecutionBinding = { async validate() {}, async launch() { effects++; },
    async observe(value) { return { ...value, state: 'completed', result: { native: true } }; }, async cancel() {} };
  const a = factory(wire.records(), execution), b = factory(wire.records(), execution);
  try {
    const values = await Promise.all([invoke(await ctx(a), 'workflow_run', input), call(await ctx(b), 'workflow_run', input)]);
    assert.equal(values[0].id, values[1].id); assert.equal(effects, 1);
    const pi = createPiTools(b, ['workflow_run']);
    try { assert.equal((await pi.tools[0].execute('pi', input)).structuredContent?.id, values[0].id); }
    finally { pi.dispose(); }
    const handler = createMcpHandler(() => createMcpServer(a, ['workflow_run']), { legacy: 'stateless', responseMode: 'auto', keepAliveMs: 0 });
    try {
      const response = await handler.fetch(new Request('http://fixture/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'workflow_run', arguments: input } }) }));
      const text = await response.text(); assert.match(text, new RegExp(String(values[0].id))); assert.equal(response.status, 200);
    } finally { await handler.close(); }
    await assert.rejects(invoke(await ctx(b), 'workflow_run', { ...input, input: { task: 'changed' } }), /conflict/);
    const recovered = factory(wire.records(), execution);
    assert.equal((await invoke(await ctx(recovered), 'workflow_status', { id: values[0].id })).state, 'completed');
    assert.equal(effects, 1);
  } finally { await wire.close(); }
});

test('lost conditional acknowledgements and stale/equal-value writes fail closed', { timeout: 10000 }, async () => {
  const wire = await transport(); let effects = 0;
  const execution: ExecutionBinding = { async validate() {}, async launch() { effects++; }, async observe(v) { return v; }, async cancel() {} };
  try {
    wire.lose();
    await assert.rejects(invoke(await ctx(factory(wire.records(), execution)), 'workflow_run', input));
    const value = await invoke(await ctx(factory(wire.records(), execution)), 'workflow_run', input);
    assert.equal(value.state, 'dispatching'); assert.equal(effects, 0); // Safe loss of liveness.
    const records = wire.records(), old = (await records.read(String(value.id)))!;
    const authority = new AdmissionAuthority(records);
    const next = await authority.update(old, { phase: 'known-unsent' });
    assert.notEqual(next.value.generation, old.value.generation);
    await assert.rejects(authority.update(old, { phase: 'known-unsent' }), /Stale/);
    wire.missing();
    await assert.rejects(authority.update(next, { phase: 'known-unsent' }), /Missing conditional/);
    assert.equal(effects, 0);
  } finally { await wire.close(); }
});

test('committed provider/lost ack, reload, revocation, scope and observation cancellation', { timeout: 10000 }, async () => {
  const wire = await transport(); let effects = 0, cancels = 0, deny = false;
  const execution: ExecutionBinding = { async validate() {}, async launch() { effects++; throw new Error('ack lost'); },
    async observe(value) { return { ...value, state: 'running' }; }, async cancel() { cancels++; } };
  const create = () => factory(wire.records(), execution, { async authorize() { if (deny) throw new Error('revoked'); } });
  try {
    const result = await invoke(await ctx(create()), 'workflow_run', input);
    assert.equal(result.state, 'uncertain');
    await invoke(await ctx(create()), 'workflow_run', input); assert.equal(effects, 1);
    assert.equal((await invoke(await ctx(create()), 'workflow_status', { id: result.id })).state, 'running');
    const waited = await invoke(await ctx(create()), 'workflow_wait', { id: result.id, timeoutSeconds: 0.01 });
    assert.equal(waited.outcome, 'timeout'); assert.equal(cancels, 0);
    const abort = new AbortController(); abort.abort();
    await assert.rejects(invoke(await ctx(create(), abort.signal), 'workflow_wait', { id: result.id, timeoutSeconds: 1 }));
    const cancellation = await invoke(await ctx(create()), 'workflow_cancel', { id: result.id });
    assert.equal(cancellation.state, 'running'); assert.equal(cancels, 1);
    assert.equal((await invoke(await ctx(create()), 'workflow_evidence', { id: result.id })).rawAccess, 'authorized-host-only');
    await assert.rejects(invoke(await ctx(create()), 'workflow_run', { ...input, workspace: 'foreign' }), /denied/);
    const foreign = factory(wire.records(), execution, { actor: 'github:2' });
    await assert.rejects(invoke(await ctx(foreign), 'workflow_status', { id: result.id }), /denied/);
    deny = true; await assert.rejects(invoke(await ctx(create()), 'workflow_run', input), /revoked/);
    assert.equal(effects, 1);
  } finally { await wire.close(); }
});

test('released source Actions provider mechanics are used without graph/role routing', { timeout: 10000 }, async () => {
  // Dynamic imports keep the portable package type graph separate from hosted installation dependencies.
  const actions = await import('../../../.github/qrspi-hosted/' + 'workflow-actions.ts');
  const contract = await import('../../../.github/qrspi-hosted/' + 'workflow-contract.ts');
  let posts = 0, request: any;
  const config = { repository: 'owner/runtime', ref: 'release', workspace: { handle: 'one', ref: 'workspace-ref' }, context: {}, allowSourceEffects: false, actorId: 42 };
  const api = async (path: string, method = 'GET', body?: any) => {
    if (method === 'POST') { posts++; request = JSON.parse(body.inputs.request); throw new Error('committed but ack lost'); }
    if (path.includes('/commits/')) return { check_runs: [] };
    return { workflow_runs: [{ id: 123, display_title: actions.workflowRunName(request.requestId), head_sha: sha, head_branch: 'release', actor: { id: 42 }, event: 'workflow_dispatch', created_at: new Date().toISOString(), status: 'in_progress', run_attempt: 1 }] };
  };
  const execution = bindActionsExecution({ ...contract, provider: actions.actionsProvider(config, api), async validate(value) { contract.validateRequest(value); } },
    { ...config, release: sha, capabilities: [], timeoutSeconds: 1 });
  const wire = await transport();
  try {
    const value = await invoke(await ctx(factory(wire.records(), execution)), 'workflow_run', input);
    assert.equal(value.state, 'uncertain'); assert.equal(posts, 1);
    const current = await invoke(await ctx(factory(wire.records(), execution)), 'workflow_status', { id: value.id });
    assert.equal(current.state, 'running'); assert.equal(posts, 1);
    assert.equal(request.workflow.path, pin.path); assert.equal(request.requestId, value.id);
  } finally { await wire.close(); }
});

test('bounded record parsing rejects oversized and malformed state', () => {
  assert.throws(() => decodeRecord('{}'));
  assert.throws(() => encodeRecord({} as Admission));
});

test('SDK permissions, oversized streams and corrupted identity never create a replacement execution', { timeout: 10000 }, async () => {
  const wire = await transport(); let effects = 0;
  const execution: ExecutionBinding = { async validate() {}, async launch() { effects++; }, async observe(v) { return v; }, async cancel() {} };
  try {
    const value = await invoke(await ctx(factory(wire.records(), execution)), 'workflow_run', input);
    const entry = [...wire.objects.values()][0];
    const original = entry.body;
    entry.body = JSON.stringify({ ...JSON.parse(original), actor: 'other' });
    await assert.rejects(invoke(await ctx(factory(wire.records(), execution)), 'workflow_run', input), /identity/);
    entry.body = ' '.repeat(256001);
    await assert.rejects(invoke(await ctx(factory(wire.records(), execution)), 'workflow_status', { id: value.id }), /bound/);
    const denied = createHostContextFactory({ actor: 'github:1', workspace: 'one', deployment, execution,
      records: { async read() { throw new Error('403'); }, async replace() { throw new Error('403'); } }, async authorize() {} });
    await assert.rejects(invoke(await denied('denied', new AbortController().signal), 'workflow_run', input), /403/);
    assert.equal(effects, 1);
  } finally { await wire.close(); }
});

test('malformed provider receipts stay uncertain and observation cannot rewrite retained identity', { timeout: 10000 }, async () => {
  const wire = await transport();
  const contract = await import('../../../.github/qrspi-hosted/' + 'workflow-contract.ts');
  const execution = bindActionsExecution({ ...contract, async validate() {}, provider: {
    async launch() { return {}; }, async status() { return { state: 'running', evidence: {} }; }, async cancel() {} } },
    { repository: pin.repository, release: sha, workspace: { handle: 'one', ref: 'ref' }, capabilities: [], timeoutSeconds: 1 });
  try {
    const value = await invoke(await ctx(factory(wire.records(), execution)), 'workflow_run', input);
    assert.equal(value.state, 'uncertain');
    await assert.rejects(invoke(await ctx(factory(wire.records(), execution)), 'workflow_status', { id: value.id }), /receipt/);
    const untrusted: ExecutionBinding = { async validate() {}, async launch() {}, async observe(v) { return { ...v, id: 'other' }; }, async cancel() {} };
    await assert.rejects(invoke(await ctx(factory(wire.records(), untrusted)), 'workflow_status', { id: value.id }), /identity/);
    assert.equal((await wire.records().read(String(value.id)))?.value.receipt.state, 'uncertain');
  } finally { await wire.close(); }
});
