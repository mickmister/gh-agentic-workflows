import { readFile } from 'node:fs/promises';
import { S3Client } from '@aws-sdk/client-s3';
import { RemoteS3Records } from '../../../../packages/workflow-runtime/src/remote-records.ts';
import { PrivateEvidence } from '../../src/grouped-goal/lifecycle/evidence.js';
import { LocalServices } from '../../src/grouped-goal/lifecycle/services.js';

const config = JSON.parse(await readFile(process.argv[2], 'utf8'));
const s3 = new S3Client({ endpoint: config.endpoint, region: 'us-east-1', forcePathStyle: true, credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey }, maxAttempts: 1, requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED' });
const records = new RemoteS3Records(s3, { ...config, prefix: 'local/', installationId: 1, workspace: 'local', actor: 'github:1' } as any);
const services = new LocalServices(config.root, new PrivateEvidence(records));

try { const handle = await services.restore(config.exported, config.expected);

  console.log(JSON.stringify({ endpoint: handle.endpoint, healthy: await handle.health(), pid: process.pid })); }
finally { await services.cleanup(); s3.destroy(); }
