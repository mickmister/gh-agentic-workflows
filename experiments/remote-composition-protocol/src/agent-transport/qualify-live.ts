import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createHarnessHost } from '@tanstack/ai-harness';
import { memoryPersistence } from '@tanstack/ai-persistence';
import { createSecrets, defineSandbox, fileSkill, withSandbox } from '@tanstack/ai-sandbox';
import { dockerSandbox } from '@tanstack/ai-sandbox-docker';
import { endpointConfig, QualificationBoundary, qualificationCapabilities, qualificationRole } from './qualification.js';

import { attemptCleanup, createAttempt, persistExclusive, snapshot } from './qualification-evidence.js';

/** Explicit parent-only entry point. No process/container/model starts on import. */
export async function qualifyLive(env: NodeJS.ProcessEnv, admitted: boolean) {
  if (!admitted) throw Error('Parent admission required');

  const config = endpointConfig(env);
  const image = env.QUALIFICATION_IMAGE;

  // Digest pin forces a deliberate parent-owned clean image, not an ambient default.
  if (!image || !/^(?:[a-zA-Z0-9./:_-]+@)?sha256:[a-f0-9]{64}$/.test(image)) throw Error('Digest-pinned clean OpenCode image required');

  const output = await createAttempt(env.QUALIFICATION_EVIDENCE_ROOT);
  const host = createHarnessHost({ persistence: memoryPersistence() });
  const boundaries: QualificationBoundary[] = [];
  const main: { role: string; ok: boolean }[] = [];
  const interviews: { role: string; ok: boolean }[] = [];
  const cleanup: { name: string; run: () => Promise<void> }[] = [];
  let cleanupFailures: string[] = [];
  const followups: (() => Promise<void>)[] = [];

  try {
    for (const role of ['author', 'auditor'] as const) {
      const marker = randomBytes(32).toString('hex');
      const boundary = new QualificationBoundary(role, marker);
      const threadId = `qualification-${role}-${randomBytes(16).toString('hex')}`;
      const values: Record<string, string> = {
        HOME: '/qualification-home', XDG_CONFIG_HOME: '/qualification-home/config',
        XDG_DATA_HOME: '/qualification-home/data', XDG_CACHE_HOME: '/qualification-home/cache',
        OPENCODE_DISABLE_AUTOUPDATE: 'true', OPENCODE_DISABLE_MODELS_FETCH: 'true',
        INFERENCE_API_KEY: env.INFERENCE_API_KEY!,
      };

      if (env.CF_ACCESS_CLIENT_ID) {
        values.CF_ACCESS_CLIENT_ID = env.CF_ACCESS_CLIENT_ID;
        values.CF_ACCESS_CLIENT_SECRET = env.CF_ACCESS_CLIENT_SECRET!;
      }

      // No host mounts, config copies, environment spread or provider fallback.
      const sandbox = defineSandbox({ id: threadId,
        provider: dockerSandbox({ image, workdir: '/workspace', publishPorts: [4096] }),
        lifecycle: { reuse: 'thread', snapshot: 'none', destroyOnComplete: false }, fileEvents: false,
        // Docker exec supplies its own HOME; explicitly seed handle env on creation.
        hooks: { onReady: async handle => { await handle.env.set(values); } },
        workspace: { source: { type: 'none' }, root: '/workspace', secrets: createSecrets(values),
          skills: [fileSkill({ path: 'AGENTS.md', content: `Qualification skill for ${role}. Your marker is ${marker}. Submit it through submit_${role}. Never delegate or access credentials.` }),
            fileSkill({ path: 'opencode.json', content: JSON.stringify(config) })] },
      });

      // Register before opening: even a partially failed open must be cleaned up.
      cleanup.push({ name: `destroy-${role}`, run: () => sandbox.destroy({ threadId, runId: 'cleanup' }) });
      const harness = qualificationRole(boundary, [withSandbox(sandbox)]);
      const session = await host.open(harness, { threadId });

      boundaries.push(boundary);

      const turn = async (phase: 'main' | 'resume' | 'interview') => {
        const operation = session.send(`Phase: ${phase}. Use your registered submission tool with the marker from AGENTS.md. Do not return the submission as final text.`);

        boundary.begin(operation.id, phase);

        try {
          await operation;
          boundary.finish(operation.id, operation.status() === 'completed');
        } catch {
          // Release active state even on provider failure; keep original identity.
          try { boundary.finish(operation.id, false); } catch { /* already finished or missing receipt */ }

          throw Error('Qualification turn failed');
        } finally {
          // Exclusive incremental evidence precedes any later turn or interview.
          await persistExclusive(output, `${role}-${phase}.json`, snapshot([boundary]));
        }
      };

      try {
        await turn('main');
        await turn('resume');
        main.push({ role, ok: true });
      } catch {
        main.push({ role, ok: false });
      }

      followups.push(async () => {
        if (!boundary.sessionId) return;

        try {
          await turn('interview');
          interviews.push({ role, ok: true });
        } catch {
          interviews.push({ role, ok: false });
        }
      });
    }

    // Main outcome is immutable before separate follow-up probes.
    await persistExclusive(output, 'main.json', { main, capabilities: qualificationCapabilities, sessions: snapshot(boundaries) });

    for (const followup of followups) await followup();

    await persistExclusive(output, 'interviews.json', interviews);
  } finally {
    cleanupFailures = await attemptCleanup([
      { name: 'final-evidence', run: () => persistExclusive(output, 'final.json', snapshot(boundaries)) },
      { name: 'host-close', run: () => host.close() },
      ...cleanup,
    ]);

    if (cleanupFailures.length) console.error(`Qualification cleanup incomplete: ${cleanupFailures.join(', ')}`);
  }

  return { main, interviews, cleanupFailures, evidence: output };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Never print provider exceptions, configs, prompts, tool payloads or environment.
  qualifyLive(process.env, process.argv.length === 3 && process.argv[2] === '--parent-approved-live')
    .then(result => { console.log(JSON.stringify(result)); process.exitCode = result.main.length === 2 && result.main.every(item => item.ok) && !result.cleanupFailures.length ? 0 : 1; })
    .catch(() => { console.error('Live qualification failed; inspect private evidence and parent-owned runtime.'); process.exitCode = 1; });
}
