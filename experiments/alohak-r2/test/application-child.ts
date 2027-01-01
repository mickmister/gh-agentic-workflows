import { applicationAction, type ApplicationAction, type HostOwnedScope } from '../src/application-worker.js';

// Offline executable only: configuration over IPC, no credential-bearing argv/env.
process.once('message', async (message: { scope: HostOwnedScope; endpoint: string; action: ApplicationAction }) => {
  try {
    const url = new URL(message.endpoint);

    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw Error('Offline only');

    const result = await applicationAction(message.scope, { bucket: 'bucket', prefix: message.scope.prefix, conditionalWrites: true,
      client: { endpoint: url.origin, region: 'auto', forcePathStyle: true,
        credentials: { accessKeyId: 'LOCAL_ONLY', secretAccessKey: 'LOCAL_ONLY' } } }, message.action);

    process.send?.({ ok: true, result }, () => process.disconnect());
  } catch {
    process.exitCode = 1;
    process.send?.({ ok: false, error: 'APPLICATION_OPERATION_FAILED' }, () => process.disconnect());
  }
});
