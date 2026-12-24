import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { S3Client } from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import { AdmissionAuthority, digest } from '../../workflow-tools/src/admission.ts';
import { RecoveryAuthority, checkpointRoots, type Checkpoint } from '../../workflow-tools/src/recovery.ts';
import { R2ExecutionRecords, createR2ExecutionRecords } from '../src/r2-records.ts';

test('conditional wire has one winner across clients, stale versions fail and lost acknowledgements are not retried', { timeout: 20000 }, async () => {
  const rows = new Map<string, { body: string; etag: string }>();
  const calls: { method: string; condition?: string; match?: string; path: string }[] = [];
  let sequence = 0, lose = false, failStatus = 0;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];

    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const path = req.url!.split('?')[0];

    calls.push({ method: req.method!, condition: req.headers['if-none-match'] as string, match: req.headers['if-match'] as string, path });
    const row = rows.get(path);
    const error = (status: number, code: string) => res.writeHead(status, { 'content-type': 'application/xml' }).end(`<Error><Code>${code}</Code></Error>`);

    if (req.method === 'GET') {
      if (!row) { error(404, 'NoSuchKey');

        return; }

      res.writeHead(200, { etag: row.etag }).end(row.body);

      return;
    }

    if (failStatus) { error(failStatus, 'NotImplemented');

      return; }

    if (req.headers['if-none-match'] !== '*' && !req.headers['if-match']) { error(400, 'ConditionRequired');

      return; }

    if (req.headers['if-none-match'] === '*' ? !!row : req.headers['if-match'] !== row?.etag) { error(412, 'PreconditionFailed');

      return; }

    const etag = `"${++sequence}"`;

    rows.set(path, { body: Buffer.concat(chunks).toString(), etag });

    if (lose) { lose = false; req.socket.destroy();

      return; }

    res.writeHead(200, { etag }).end();
  });

  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
  const client = () => new S3Client({ endpoint: `http://127.0.0.1:${(server.address() as any).port}`, region: 'auto', forcePathStyle: true,
    credentials: { accessKeyId: 'test', secretAccessKey: 'test' }, maxAttempts: 1, requestChecksumCalculation: 'WHEN_REQUIRED' });
  const clients = [client(), client()];
  const stores = clients.map(c => new R2ExecutionRecords(c, 'private', 'installation'));
  const authorities = stores.map(s => new AdmissionAuthority(s));
  const pin = { repository: 'test/source', commit: 'a'.repeat(40), path: 'workflow.yml' };
  const receipt = { id: 'pending', workspace: 'test', state: 'dispatching' as const, resolved: {
    intent: { workspace: 'test', key: 'same', workflow: 'custom', input: {} }, runtime: pin, definition: pin, sources: [],
    policies: { standaloneResult: 'receipt' as const, onboardingStorage: 'configured-store' as const, workflowPublication: 'explicit' as const },
  } };

  try {
    const admitted = await Promise.all(authorities.map(a => a.admit('actor', receipt)));

    assert.equal(admitted.filter(a => a.created).length, 1);
    assert.equal(sequence, 1);
    const first = admitted[0].current;

    await authorities[0].update(first, { phase: 'attempted' });
    await assert.rejects(authorities[1].update(first, { phase: 'acknowledged' }), /Stale execution/);
    const current = (await stores[0].read(first.value.receipt.id))!;

    lose = true;
    const before = calls.filter(c => c.method === 'PUT').length;

    await assert.rejects(authorities[0].update(current, { phase: 'acknowledged' }));
    assert.equal(calls.filter(c => c.method === 'PUT').length, before + 1, 'SDK does not retry an uncertain conditional commit');
    assert.equal((await stores[1].read(first.value.receipt.id))!.value.phase, 'acknowledged');

    for (const status of [409, 501, 403]) {
      failStatus = status;
      const row = (await stores[0].read(first.value.receipt.id))!;
      const before = calls.filter(c => c.method === 'PUT').length;

      await assert.rejects(authorities[0].update(row, { cancellationRequested: true }));
      assert.equal(calls.filter(c => c.method === 'PUT').length, before + 1);
    }

    failStatus = 0;
    const recovery = stores.map((s, i) => new RecoveryAuthority(authorities[i], s, () => 1000));
    const owner = randomUUID();
    const active = await recovery[0].begin((await stores[0].read(first.value.receipt.id))!, {
      owner, occurrence: 'custom/loop[3]/role[17]', contextDigest: 'b'.repeat(64), environmentDigest: 'c'.repeat(64), deadline: 10000,
    });
    const stopped = await recovery[0].quiesce(active, owner, 1, digest({ joined: owner }));
    const checkpoint: Checkpoint = { version: 1, execution: stopped.value.receipt.id, intentDigest: stopped.value.digest,
      owner, fence: 1, occurrence: stopped.value.recovery!.occurrence, contextDigest: 'b'.repeat(64), session: 'exact',
      sessionPath: 'native/session.jsonl', enginePath: 'engine/state.json', environmentDigest: 'c'.repeat(64),
      roots: [...checkpointRoots], entries: [
        ...checkpointRoots.map(path => ({ kind: 'directory' as const, path, mode: 0o700 })),
        { kind: 'file', path: 'native/session.jsonl', mode: 0o600, data: Buffer.from('{"type":"session","id":"exact"}\n').toString('base64') },
        { kind: 'file', path: 'engine/state.json', mode: 0o600, data: Buffer.from('{"status":"paused"}').toString('base64') },
      ], unresolvedEffects: [], nonRestorable: [] };

    lose = true; // Blob lands but its response is lost. The mutable head cannot advance.
    await assert.rejects(recovery[0].publish(stopped, owner, 1, checkpoint));
    assert.equal((await stores[1].read(first.value.receipt.id))!.value.recovery!.state, 'quiesced');
    assert.deepEqual(await stores[1].readCheckpoint(first.value.receipt.id, digest(checkpoint)), checkpoint);
    const published = await recovery[0].publish(stopped, owner, 1, checkpoint);
    const claims = await Promise.allSettled(recovery.map(r => r.claim(published, randomUUID())));

    assert.equal(claims.filter(r => r.status === 'fulfilled').length, 1, 'independent wire clients cannot both continue');
    await assert.rejects(recovery[1].claim((await stores[1].read(first.value.receipt.id))!, randomUUID()), /released checkpoint/);
    const blobKey = [...rows.keys()].find(key => key.includes('/checkpoints/'))!;

    rows.get(blobKey)!.body = rows.get(blobKey)!.body.replace('"environmentDigest":"' + 'c'.repeat(64), '"environmentDigest":"' + 'd'.repeat(64));
    await assert.rejects(stores[1].readCheckpoint(first.value.receipt.id, digest(checkpoint)), /Corrupt checkpoint/);
    assert.ok(calls.filter(c => c.method === 'PUT').every(c => c.condition === '*' || !!c.match));
    assert.ok(calls.every(c => c.path.startsWith('/private/executions/installation/')));
    assert.equal(first.value.receipt.id, digest(['test', 'actor', 'same']));
    assert.throws(() => createR2ExecutionRecords({ endpoint: 'https://b2.invalid/', bucket: 'private', scope: 'x', credentials: { accessKeyId: 'test', secretAccessKey: 'test' } }), /explicit configured R2/);
  } finally {
    clients.forEach(c => c.destroy()); server.closeAllConnections();
    await new Promise<void>(ok => server.close(() => ok()));
  }
});

test('conditional record reads abort a real stalled body with the owning reason', { timeout: 10000 }, async () => {
  const controller = new AbortController(), reason = new Error('owning recovery deadline');
  let closed!: () => void;
  const disconnected = new Promise<void>(ok => { closed = ok; });
  const server = createServer((_req, res) => {
    res.on('close', closed);
    res.writeHead(200, { etag: 'partial' }); res.write('{"partial":');
    setTimeout(() => controller.abort(reason), 25);
  });

  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
  const client = new S3Client({ endpoint: `http://127.0.0.1:${(server.address() as any).port}`, region: 'auto', forcePathStyle: true,
    credentials: { accessKeyId: 'test', secretAccessKey: 'test' }, maxAttempts: 1 });

  try {
    const store = new R2ExecutionRecords(client, 'private', 'fixture', controller.signal);

    await assert.rejects(store.read('a'.repeat(64)), error => error === reason);
    await disconnected;
    await assert.rejects(store.read('a'.repeat(64)), error => error === reason);
  } finally { client.destroy(); server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok())); }
});
