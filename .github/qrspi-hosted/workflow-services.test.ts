import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { S3Client } from '@aws-sdk/client-s3';
import { R2ExecutionRecords } from './r2-records.ts';
import { createWorkflowServices } from './workflow-services.ts';
import { workflowRunName } from './workflow-actions.ts';
import { invoke, type Invocation } from '../../packages/workflow-tools/src/definitions.ts';
import { digest } from './workflow-contract.ts';

test('production Actions binding and conditional SDK wire: races, lost ack, cancellation, wait and authorization', { timeout: 15000 }, async () => {
  const rows = new Map<string, { body: string; etag: string }>(); let revision = 0;
  const server = createServer(async (req, res) => {
    const key = req.url!.split('?')[0], old = rows.get(key);
    if (req.method === 'GET') {
      if (!old) { res.writeHead(404, { 'content-type': 'application/xml' }).end('<Error><Code>NoSuchKey</Code></Error>'); return; }
      res.writeHead(200, { etag: old.etag }).end(old.body); return;
    }
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    if (req.headers['if-none-match'] === '*' ? !!old : !old || req.headers['if-match'] !== old.etag) {
      res.writeHead(412, { 'content-type': 'application/xml' }).end('<Error><Code>PreconditionFailed</Code></Error>'); return;
    }
    const etag = `"${++revision}"`; rows.set(key, { body: Buffer.concat(chunks).toString(), etag }); res.writeHead(200, { etag }).end();
  });
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
  const clients = [0, 1].map(() => new S3Client({ endpoint: `http://127.0.0.1:${(server.address() as any).port}`, region: 'auto', forcePathStyle: true,
    maxAttempts: 1, credentials: { accessKeyId: 'fixture', secretAccessKey: 'fixture' }, requestChecksumCalculation: 'WHEN_REQUIRED' }));
  const sha = 'a'.repeat(40), definition = 'demo/workflow.yml', catalog = '.github/agent-workflows/catalog.json';
  const files: Record<string, string> = { [catalog]: JSON.stringify([{ path: definition }]), [definition]: `schema_version: '1.0'
workflow: {id: demo, name: Demo, version: '1'}
x-host:
  inputSchema: {type: object, additionalProperties: false}
  outputSchema: {type: object}
  capabilities: [pi-native]
  effects: read
  qualification: []
x-portable: {files: []}
steps: []
` };
  let posts = 0, cancels = 0, visible = false, canceled = false, admitted: any, request: any;
  const config = {
    deployment: { deployment: { repository: 'owner/repo', commit: sha, path: catalog }, runtime: { repository: 'owner/repo', commit: sha, path: 'release.json' },
      sources: [{ repo: 'source', repository: 'owner/source', commit: 'b'.repeat(40) }], supportedCapabilities: ['pi-native'] },
    actions: { repository: 'owner/repo', ref: 'main', workspace: { handle: 'demo', ref: 'workspace-pin' }, context: {}, allowSourceEffects: false, actorId: 7 },
    async authorize(actor: string, workspace: string) { if (actor !== 'alice' || workspace !== 'demo') throw new Error('Denied'); },
    async validateSources(sources: any) { assert.equal(sources[0].commit, 'b'.repeat(40)); },
    async read(value: any) { const { maxBytes, ...pin } = value; return { ...pin, type: 'file', text: files[value.path] }; },
    async api(path: string, method = 'GET', body?: any) {
      if (path.endsWith('/dispatches')) {
        posts++; request = JSON.parse(body.inputs.request);
        admitted = [...rows.values()].map(row => JSON.parse(row.body)).find(row => row.receipt.id === request.requestId);
        assert.equal(admitted.phase, 'attempted'); throw new Error('Lost POST acknowledgement');
      }
      if (path.endsWith('/cancel')) { cancels++; canceled = true; throw new Error('Lost cancel acknowledgement'); }
      if (path.includes('/contents/')) { const file = path.split('/contents/')[1].split('?')[0], text = files[file]; return { type: 'file', encoding: 'base64', size: Buffer.byteLength(text), content: Buffer.from(text).toString('base64') }; }
      if (path.includes('/check-runs')) return { check_runs: canceled ? [{ name: 'Workflow observation', app: { slug: 'github-actions' }, external_id: `workflow:${digest({ requestId: request.requestId })}:42`, status: 'completed',
        output: { summary: JSON.stringify({ runId: digest({ requestId: request.requestId }), requestDigest: digest(request), executionId: '42-1', status: 'completed', result: { acceptedCandidate: null, deliveredSource: null } }) } }] : [] };
      if (path.includes('/commits/')) return { sha };
      if (path.includes('/runs?')) return { workflow_runs: visible ? [{ id: 42, run_attempt: 1, display_title: workflowRunName(request.requestId), head_sha: sha, head_branch: 'main', actor: { id: 7 }, event: 'workflow_dispatch', created_at: admitted.admittedAt,
        status: canceled ? 'completed' : 'in_progress', conclusion: canceled ? 'cancelled' : null }] : [] };
      throw new Error('Unexpected API route');
    },
  };
  try {
    const services = await Promise.all(clients.map(client => createWorkflowServices({ ...config, records: new R2ExecutionRecords(client, 'private', 'installation') })));
    const context = (index: number, actor = 'alice'): Invocation => ({ actor, callId: 'fixture', signal: new AbortController().signal, authorize: async () => {}, services: services[index] });
    const input = { workspace: 'demo', key: 'stable', workflow: 'demo', input: {} };
    const results = await Promise.all(services.map((_, i) => invoke(context(i), 'workflow_run', input)));
    assert.equal(posts, 1); assert.equal(results[0].id, results[1].id);
    const id = results[0].id;
    await assert.rejects(invoke(context(0), 'workflow_run', { ...input, input: { extra: true } }));
    await assert.rejects(invoke(context(0, 'mallory'), 'workflow_status', { id }));
    await invoke(context(1), 'workflow_run', input); assert.equal(posts, 1);
    assert.equal((await invoke(context(0), 'workflow_wait', { id, timeoutSeconds: 0 })).outcome, 'timeout'); assert.equal(cancels, 0);
    visible = true;
    const status: any = await invoke(context(0), 'workflow_status', { id }); assert.equal(status.provider.runId, '42'); assert.equal(status.state, 'running');
    await invoke(context(0), 'workflow_cancel', { id }); await invoke(context(1), 'workflow_cancel', { id }); assert.equal(cancels, 1);
    const retained = [...rows.values()].map(row => JSON.parse(row.body))[0]; assert.equal(retained.cancellationDelivery, 'confirmed');
    const evidence: any = await invoke(context(1), 'workflow_evidence', { id }); assert.equal(evidence.evidence.methodologyAcceptance, null);
  } finally { clients.forEach(client => client.destroy()); server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok())); }
});
