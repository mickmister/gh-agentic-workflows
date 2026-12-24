import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { resolve, join } from 'node:path';
import { S3Client, CreateBucketCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { RemoteS3Records } from '../../../../packages/workflow-runtime/src/remote-records.ts';
import { PrivateEvidence } from '../../src/grouped-goal/lifecycle/evidence.js';
import { LocalServices } from '../../src/grouped-goal/lifecycle/services.js';

const root = resolve(process.env.LIFECYCLE_EVIDENCE!);

await mkdir(root, { recursive: true, mode: 0o700 });
const binary = process.env.GROUPED_MINIO_BINARY!;

assert.equal(createHash('sha256').update(await readFile(binary)).digest('hex'), '7c5bd8512c6e966455b1d198209358b2d191c77a83ab377c4073281065fb855f');
const reserve = createServer().listen(0, '127.0.0.1');

await once(reserve, 'listening');
const port = (reserve.address() as any).port;

await new Promise<void>(ok => reserve.close(() => ok()));
const data = await mkdtemp('/dev/shm/lifecycle-minio-');
const accessKeyId = 'local' + randomBytes(10).toString('hex'), secretAccessKey = randomBytes(32).toString('hex');
const log = await import('node:fs').then(fs => fs.openSync(join(root, 'minio.private.log'), 'wx', 0o600));
const processMinio = spawn(binary, ['server', data, '--address', `127.0.0.1:${port}`, '--console-address', '127.0.0.1:0'], { env: { PATH: '/usr/bin:/bin', MINIO_ROOT_USER: accessKeyId, MINIO_ROOT_PASSWORD: secretAccessKey, MINIO_BROWSER: 'off' }, stdio: ['ignore', log, log] });
const minioExit = once(processMinio, 'exit');
const endpoint = `http://127.0.0.1:${port}`;
const s3 = new S3Client({ endpoint, region: 'us-east-1', forcePathStyle: true, credentials: { accessKeyId, secretAccessKey }, maxAttempts: 1, requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED' });
const bucket = 'lifecycle';
const records = new RemoteS3Records(s3, { endpoint, region: 'us-east-1', bucket, prefix: 'local/', installationId: 1, workspace: 'local', actor: 'github:1', accessKeyId, secretAccessKey } as any);
const archive = new PrivateEvidence(records), services = new LocalServices(join(root, 'services'), archive);
const passed: string[] = [];
const claim = { owner: randomUUID(), fence: 1 as const, specDigest: 'b'.repeat(64), contextDigest: 'c'.repeat(64), deadline: Date.now() + 600000 };
const execution = 'a'.repeat(64), expected = { execution, owner: claim.owner, fence: 1, specDigest: claim.specDigest };

try {
  let healthy = false;

  for (let i = 0; i < 100; i++) { try { healthy = (await fetch(endpoint + '/minio/health/live')).ok;

      if (healthy) break; } catch {}

    await new Promise(ok => setTimeout(ok, 100)); }

  assert(healthy); await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  const service = await services.otlp('otel');

  assert.strictEqual(await services.otlp('otel'), service); passed.push('owned process reused across job steps');
  const body = randomBytes(26_000_001); // Exceeds legacy 24MB checkpoint and old native-file envelopes.

  assert((await fetch(service.endpoint + '/v1/traces', { method: 'POST', body })).ok);
  const bodies = (await readdir(join(service.data, 'requests'))).filter(f => f.endsWith('.body'));

  assert.equal(bodies.length, 1); assert.deepEqual(await readFile(join(service.data, 'requests', bodies[0])), body);
  passed.push('actual loopback OTLP preserves complete 26MB incoming bytes');
  const exported = await services.export('otel', execution, claim);

  assert(exported.archive.bytes > 26_000_001); assert(!await service.health());
  await writeFile(join(root, 'export.private.json'), JSON.stringify({ exported, expected }, null, 2), { mode: 0o600 });
  const restoreRoot = join(root, 'fresh-home');

  await mkdir(restoreRoot);
  // Fresh OS process restores archive and launches a NEW receiver, not a serialized PID/socket.
  const config = { endpoint, bucket, accessKeyId, secretAccessKey, exported, expected, root: restoreRoot };
  const configFile = join(root, 'restore.private.json');

  await writeFile(configFile, JSON.stringify(config), { mode: 0o600 });
  const child = spawn(process.execPath, ['--import', resolve('node_modules/tsx/dist/loader.mjs'), resolve('tests/lifecycle/restore.ts'), configFile], { env: { PATH: process.env.PATH, HOME: restoreRoot }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';

  child.stdout.on('data', p => stdout += p); child.stderr.on('data', p => stderr += p);
  const [code] = await once(child, 'exit');

  await writeFile(join(root, 'restore-process.json'), JSON.stringify({ pid: child.pid, code, stdout, stderr })); assert.equal(code, 0);
  const restored = JSON.parse(stdout);

  assert.notEqual(restored.endpoint, service.endpoint);
  assert.deepEqual(await readFile(join(restoreRoot, 'otel/requests', bodies[0])), body);
  passed.push('fresh HOME/process restores service and complete bytes, obtains new endpoint');
  await assert.rejects(archive.restore({ ...exported.archive, digest: 'd'.repeat(64) }, join(root, 'bad'), expected), /authority\/digest/);
  await assert.rejects(archive.restore(exported.archive, join(root, 'bad-owner'), { ...expected, owner: randomUUID() }), /authority\/digest/);
  await assert.rejects(archive.restore({ ...exported.archive, version: 'stale' }, join(root, 'stale'), expected), /stale/);
  passed.push('corrupt/stale manifest and owner mismatch refuse restore');
  const foreignKey = 'foreign/' + exported.archive.key;

  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: foreignKey, Body: (await records.get(exported.archive.key))!.text }));
  await assert.rejects(archive.restore({ ...exported.archive, key: foreignKey }, join(root, 'foreign-scope'), expected), /foreign namespace/);
  passed.push('valid manifest bytes in a foreign storage namespace cannot be restored');
  const originalPut = records.put.bind(records); let failed = false;

  records.put = async (key, text, expectedVersion) => { if (!failed && key.includes('/chunks/')) { failed = true;

      throw Error('injected pre-upload failure'); }

    return originalPut(key, text, expectedVersion); };

  await assert.rejects(archive.retain(execution, { ...claim, owner: randomUUID() }, service.data), /incomplete/);
  passed.push('partial upload never publishes complete manifest');

  records.put = async (key, text, expectedVersion) => { const value = await originalPut(key, text, expectedVersion);

    throw Error('injected unknown acknowledgement after write'); };

  const reconciled = await archive.retain(execution, claim, service.data);

  assert(reconciled.bytes > body.length);
  passed.push('unknown PUT acknowledgements reconcile by exact readback without replay'); records.put = originalPut;
  // Tamper with a real retained index. The manifest still has the original final hash chain.
  const manifest = JSON.parse((await records.get(exported.archive.key))!.text);
  const large = manifest.files.find((f: any) => f.path.endsWith('.body'));

  assert(large.index.pages > 1);
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: large.index.prefix + '0.json', Body: JSON.stringify({ version: 1, index: 0, previous: 'corrupt', chunks: [] }) }));
  await assert.rejects(archive.restore(exported.archive, join(root, 'bad-index'), expected), /index page/);
  passed.push('real S3 corrupt multi-page index fails exact restore');
  await writeFile(join(root, 'verification.json'), JSON.stringify({ passed, count: passed.length, minioPid: processMinio.pid, inference: 'none; service/retention only', bytes: body.length }, null, 2));
  console.log(JSON.stringify({ count: passed.length, passed }));
} finally { await services.cleanup(); s3.destroy(); processMinio.kill('SIGTERM'); await minioExit; await import('node:fs').then(fs => fs.closeSync(log)); await rm(data, { recursive: true, force: true }); }
