import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { transfer, objectKey, flushDirectory } from './transfer.ts';
import { requireQuiescence } from './processes.ts';
import { helperSource } from './pins.ts';

async function main() {
  const base = process.env.RUNNER_TEMP!;
  const helper = process.env.RECOVERY_HELPER!;

  assert.equal(execFileSync('git', ['-C', helper, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), helperSource);
  const source = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

  assert.equal(source, process.env.GITHUB_SHA);
  assert.match(source, /^[a-f0-9]{40}$/);
  const runId = process.env.GITHUB_RUN_ID!, attempt = process.env.GITHUB_RUN_ATTEMPT!;

  assert.match(runId, /^\d+$/); assert.match(attempt, /^\d+$/);
  const operation = join(base, 'recovery-adoption-operation');

  requireQuiescence(join(base, 'recovery-private'));
  mkdirSync(operation, { mode: 0o700 });
  flushDirectory(base);
  const { seal } = await import(pathToFileURL(resolve(helper, 'scripts/retain-recovery-evidence.ts')).href);
  const capture = seal(base, { source, helperSource, runId, attempt, job: process.env.GITHUB_JOB! }, process.env.QUALIFICATION_STATUS ?? 'unknown');

  // transfer persists sealed bytes and immutable intent before any external PUT.
  const required = (name: string) => { const value = process.env[name];

    assert(value);

    return value; };

  const endpoint = required('S3_CACHE_URL');

  assert.equal(new URL(endpoint).protocol, 'https:');
  const prefix = process.env.S3_CACHE_PREFIX ?? '';
  const pathStyle = required('S3_CACHE_PATH_STYLE');

  assert(['true', 'false'].includes(pathStyle));
  const client = new S3Client({ endpoint, region: required('S3_CACHE_REGION'), forcePathStyle: pathStyle === 'true', maxAttempts: 1,
    credentials: { accessKeyId: required('S3_CACHE_ACCESS_KEY_ID'), secretAccessKey: required('S3_CACHE_SECRET_ACCESS_KEY') } });
  const key = objectKey(prefix, runId, attempt);

  try {
    const result = await transfer({ put: input => client.send(new PutObjectCommand(input as any), { abortSignal: AbortSignal.timeout(120_000) }), get: input => client.send(new GetObjectCommand(input as any), { abortSignal: AbortSignal.timeout(120_000) }) }, required('S3_CACHE_BUCKET'), key, capture.bytes, join(operation, 'intent.json'));

    console.log(JSON.stringify({ status: 'private-readback-verified', ...result }));
  } finally { client.destroy(); }

  assert(capture.cleanStop);
  assert.equal(process.env.QUALIFICATION_STATUS, 'success');
}

main().catch(() => { console.error('Private retention/qualification blocked; reconcile exact run/attempt object read-only.'); process.exitCode = 1; });
