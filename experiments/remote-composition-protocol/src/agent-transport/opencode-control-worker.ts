import { randomBytes } from 'node:crypto';
import { createHarnessHost } from '@tanstack/ai-harness';
import { memoryPersistence } from '@tanstack/ai-persistence';
import { createSecrets, defineSandbox, fileSkill, withSandbox } from '@tanstack/ai-sandbox';
import { dockerSandbox } from '@tanstack/ai-sandbox-docker';
import { endpointConfig } from './qualification.js';
import { attemptCleanup } from './qualification-evidence.js';
import { OpencodeControlBoundary, opencodeControlRole, runOpencodeControl } from './opencode-control.js';
import type { OpencodeControlStage } from './opencode-control-diagnostic.js';

const emit = (stage: OpencodeControlStage) => { process.send?.({ stage }); };

async function run() {
  if (!process.send) throw Error('Internal supervised worker only');

  const config = endpointConfig(process.env);
  const image = process.env.QUALIFICATION_IMAGE;

  if (!image || !/^(?:[a-zA-Z0-9./:_-]+@)?sha256:[a-f0-9]{64}$/.test(image)) throw Error('Digest-pinned clean image required');

  const threadId = `active-control-${randomBytes(16).toString('hex')}`;
  const values: Record<string, string> = {
    HOME: '/qualification-home', XDG_CONFIG_HOME: '/qualification-home/config',
    XDG_DATA_HOME: '/qualification-home/data', XDG_CACHE_HOME: '/qualification-home/cache',
    OPENCODE_DISABLE_AUTOUPDATE: 'true', OPENCODE_DISABLE_MODELS_FETCH: 'true', INFERENCE_API_KEY: process.env.INFERENCE_API_KEY!,
  };

  if (process.env.CF_ACCESS_CLIENT_ID) {
    values.CF_ACCESS_CLIENT_ID = process.env.CF_ACCESS_CLIENT_ID;
    values.CF_ACCESS_CLIENT_SECRET = process.env.CF_ACCESS_CLIENT_SECRET!;
  }

  // Same audited isolation primitives as qualify-live.ts. No ambient mounts or fallback.
  const sandbox = defineSandbox({ id: threadId,
    provider: dockerSandbox({ image, workdir: '/workspace', publishPorts: [4096] }),
    lifecycle: { reuse: 'thread', snapshot: 'none', destroyOnComplete: false }, fileEvents: false,
    hooks: { onReady: async handle => { await handle.env.set(values); } },
    workspace: { source: { type: 'none' }, root: '/workspace', secrets: createSecrets(values),
      skills: [fileSkill({ path: 'opencode.json', content: JSON.stringify({ ...config,
        permission: { '*': 'deny', tanstack_hold_active: 'allow' } }) })] },
  });
  const host = createHarnessHost({ persistence: memoryPersistence() });

  try {
    const boundary = new OpencodeControlBoundary(emit);
    const session = await host.open(opencodeControlRole(boundary, [withSandbox(sandbox)]), { threadId });

    try {
      await runOpencodeControl(session.send('Call hold_active exactly once with {}. No other tools.'), boundary);
    } catch {
      emit('oc-run-failed');
    }

    // Deliberately no continuation: native idle and abort success are not observable.
    process.exitCode = 1;
  } finally {
    emit('oc-close-start');
    const failures = await attemptCleanup([
      { name: 'host-close', run: () => host.close() },
      { name: 'sandbox-destroy', run: () => sandbox.destroy({ threadId, runId: 'cleanup' }) },
    ]);

    emit(failures.length ? 'oc-close-failed' : 'oc-close-completed');
  }
}

try { await run(); } catch { emit('oc-setup-failed'); process.exitCode = 1; }
finally { process.disconnect?.(); }
