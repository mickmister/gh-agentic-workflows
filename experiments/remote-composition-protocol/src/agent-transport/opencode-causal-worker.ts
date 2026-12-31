import { randomBytes } from 'node:crypto';
import { toolDefinition } from '@tanstack/ai';
import { nodeHttpBridgeProvisioner } from '@tanstack/ai-sandbox';
import { dockerSandbox } from '@tanstack/ai-sandbox-docker';
import { startOpencodeServerInSandbox } from '@tanstack/ai-opencode';
import { endpointConfig } from './qualification.js';
import { attemptCleanup } from './qualification-evidence.js';
import { installedOpencodeClient } from './opencode-sdk-client.js';
import { createCausalSandbox, startCausalServer } from './opencode-causal-server.js';
import { CausalObservation, type CausalLabel } from './opencode-causal.js';

const emit = (stage: CausalLabel) => { process.send?.({ stage }); };

async function run() {
  if (!process.send) throw Error('Supervised parent admission required');

  const config = endpointConfig(process.env);
  const image = process.env.QUALIFICATION_IMAGE;

  if (!image || !/^(?:[a-zA-Z0-9./:_-]+@)?sha256:[a-f0-9]{64}$/.test(image)) throw Error('Pinned image required');

  const id = `causal-${randomBytes(16).toString('hex')}`;
  const marker = randomBytes(24).toString('hex');
  const messageID = `msg_${randomBytes(16).toString('hex')}`;
  const provider = dockerSandbox({ image, workdir: '/workspace', publishPorts: [4096] });
  let sandbox: Awaited<ReturnType<typeof provider.create>> | undefined;
  let server: Awaited<ReturnType<typeof startOpencodeServerInSandbox>> | undefined;
  let bridge: Awaited<ReturnType<typeof nodeHttpBridgeProvisioner.provision>> | undefined;
  let observer: CausalObservation | undefined;
  let iterator: AsyncGenerator<unknown> | undefined;
  let pump: Promise<void> | undefined;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const lifetime = new AbortController();
  let closing = false;

  try {
    bridge = await nodeHttpBridgeProvisioner.provision([
      toolDefinition({ name: 'hold_active', description: 'Harmless single-use interruption barrier.',
        inputSchema: { type: 'object', properties: { marker: { type: 'string' } }, required: ['marker'], additionalProperties: false } })
        .server(async args => {
          if (!observer) throw Error('Observer unavailable');

          observer.hostBarrier(args);
          await barrier;

          return 'probe barrier closed; never repeat';
        }),
    ], { provider: 'docker', threadId: id });
    const env: Record<string, string> = {
      HOME: '/qualification-home', XDG_CONFIG_HOME: '/qualification-home/config',
      XDG_DATA_HOME: '/qualification-home/data', XDG_CACHE_HOME: '/qualification-home/cache',
      OPENCODE_DISABLE_AUTOUPDATE: 'true', OPENCODE_DISABLE_MODELS_FETCH: 'true',
      INFERENCE_API_KEY: process.env.INFERENCE_API_KEY!,
    };

    if (process.env.CF_ACCESS_CLIENT_ID) {
      env.CF_ACCESS_CLIENT_ID = process.env.CF_ACCESS_CLIENT_ID;
      env.CF_ACCESS_CLIENT_SECRET = process.env.CF_ACCESS_CLIENT_SECRET!;
    }

    // Server-only config contains bridge authentication; never argv/tool input.
    env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ ...config,
      permission: { '*': 'deny', tanstack_hold_active: 'allow' },
      mcp: { tanstack: { type: 'remote', url: bridge.url, headers: { Authorization: `Bearer ${bridge.token}` }, enabled: true } },
    });
    sandbox = await createCausalSandbox(provider, id);
    // Deliberately NOT linked to turn cancellation. Only cleanup owns lifetime.
    server = await startCausalServer(sandbox, env);
    const createClient = await installedOpencodeClient();
    const client = createClient({ baseUrl: server.baseUrl, headers: server.headers });
    const created = await client.session.create({ body: { title: 'isolated interruption measurement' }, redirect: 'error' });

    if (!created.response.ok || !created.data?.id) throw Error('Session creation uncertain');

    const sessionId = created.data.id;

    observer = new CausalObservation(client, sessionId, messageID, marker, emit);
    const subscription = await client.event.subscribe({ signal: lifetime.signal, redirect: 'error', sseMaxRetryAttempts: 1,
      onSseError: () => { if (!closing) observer?.lost(); } });

    iterator = subscription.stream;
    // Native server.connected proves subscription delivery before prompt dispatch.
    let connected!: () => void;
    const ready = new Promise<void>(resolve => { connected = resolve; });
    let seenConnected = false;

    pump = (async () => {
      try {
        for await (const event of iterator!) {
          if (!seenConnected) {
            const first = event as { type?: unknown; properties?: unknown };

            if (first?.type !== 'server.connected' || !first.properties || typeof first.properties !== 'object' || Array.isArray(first.properties)) {
              observer!.lost();
              break;
            }

            seenConnected = true;
            emit('causal-connected');
            connected();
          }

          observer!.event(event);
        }

        if (!closing) observer!.lost();
      } catch { if (!closing) observer!.lost(); }
    })();

    if (!await Promise.race([ready.then(() => true), observer.done.then(() => false)])) throw Error('Subscription uncertain');

    const prompt = client.session.promptAsync({ path: { id: sessionId }, redirect: 'error', body: {
      messageID, model: { providerID: 'qualification', modelID: 'gpt-6.1-sol' },
      parts: [{ type: 'text', text: `Call hold_active exactly once with {"marker":"${marker}"}. No other tools, commands, files, network or delegation. Never repeat.` }],
    } }).then(result => {
      if (!result.response.ok || result.error !== undefined) observer!.lost();
    }, () => { observer!.lost(); });

    if (!await Promise.race([observer.active.then(() => true), observer.done.then(() => false)])) throw Error('Active evidence unavailable');

    await observer.abort();
    const measured = await observer.done;

    await prompt;
    process.exitCode = measured && observer.measured() ? 0 : 1;
  } finally {
    closing = true;
    lifetime.abort();
    release();
    observer?.close();
    const failures = await attemptCleanup([
      { name: 'event-reader', run: async () => { await pump; await iterator?.return(undefined); } },
      { name: 'server-dispose', run: async () => { await server?.dispose(); } },
      { name: 'bridge-close', run: async () => { await bridge?.close(); } },
      { name: 'sandbox-destroy', run: async () => { if (sandbox) await sandbox.destroy(); else await provider.destroy({ id }); } },
    ]);

    emit(failures.length ? 'causal-cleanup-failed' : 'causal-cleanup-completed');

    if (failures.length) process.exitCode = 1;
  }
}

try { await run(); } catch { emit('causal-setup-failed'); process.exitCode = 1; }
finally { process.disconnect?.(); }
