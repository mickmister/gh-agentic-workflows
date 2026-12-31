import { createR2Runner, type PendingReview } from '../src/runner.js';
import { createS3WorkflowStore } from '@candidate/workflow-store-s3';

const [endpoint, operation, raw = '{}'] = process.argv.slice(2);
const url = new URL(endpoint);

if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw Error('Loopback fixture only');

const options = { bucket: 'bucket', prefix: 'alohak/', conditionalWrites: true as const,
  client: { endpoint, region: 'auto', forcePathStyle: true,
    credentials: { accessKeyId: 'LOCAL_ONLY', secretAccessKey: 'LOCAL_ONLY' } } };
const runner = createR2Runner(options);
const args = JSON.parse(raw);
const runId = 'release-run';
let result: unknown;

try {
  switch (operation) {
    case 'run': result = await runner.run('local-release', { release: '1.2.3' }, runId); break;
    case 'duplicate-release': result = await runner.run('local-release', { release: 'conflicting-release' }, runId); break;
    case 'duplicate-budget': result = await runner.run('local-budget', { items: [{ name: 'conflict', cents: 99 }], ceilingCents: 100 }, runId); break;
    case 'inspect': result = await runner.inspect(runId); break;
    case 'status': result = await runner.status(runId); break;
    case 'recover': result = await runner.recover(runId); break;

    case 'answer': {
      // Caller retains the original descriptor; no pre-inspect can mask API rejection.
      result = await runner.answer({ ...args.review, ...args.patch } as PendingReview, args.answers);
      break;
    }

    case 'invalid-run': result = await runner.run('local-release', { release: '' }, 'invalid'); break;
    case 'missing': result = await runner.recover('missing'); break;

    case 'history': {
      const store = createS3WorkflowStore(options);

      try { result = { events: await store.readEvents({ runId }), pending: await store.loadPendingDelivery(runId) ?? null }; }
      finally { store.close(); }

      break;
    }

    default: throw Error('Unknown test operation');
  }

  console.log(JSON.stringify({ ok: true, result: result ?? null }));
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : 'Failed' }));
  process.exitCode = 1;
} finally { runner.close(); }
