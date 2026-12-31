import { fork } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { opencodeControlStages } from './opencode-control-diagnostic.js';
import { controlDiagnosticStages } from './control-diagnostic.js';
import { probeFailures } from './probe-diagnostic.js';
import type { ProbeDiagnostic } from './diagnostics.js';

const stages = new Set(['session-start', 'session-ready', 'session-failed', 'permission-denied', 'tool-observed',
  'prompt-start', 'prompt-completed', 'prompt-failed', 'cancel-start', 'dispose',
  'causal-connected', 'causal-active', 'causal-terminal', 'causal-rejected', 'causal-measured',
  'causal-cleanup-completed', 'causal-cleanup-failed', 'causal-setup-failed',
  'native-abort-request', 'native-abort-true', 'native-abort-false', 'native-abort-http-error',
  'native-abort-uncertain', 'native-idle-before-response', 'native-idle', 'native-session-conflict',
  'native-events-lost', 'native-observer-closed',
  ...opencodeControlStages, ...controlDiagnosticStages, 'active', 'interrupt-sent', 'interrupt-ack', 'terminal', 'continued', 'fresh-ack', 'qualified']);
const tools = new Set(['submit_author', 'submit_auditor', 'read', 'unknown']);

/** Reconstruct a tiny IPC allowlist; never forward child objects or exceptions. */
export function safeDiagnostic(value: unknown): ProbeDiagnostic | undefined {
  if (!value || typeof value !== 'object') return;

  const event = value as Record<string, unknown>;

  if (typeof event.stage !== 'string' || !stages.has(event.stage)) return;

  return { stage: event.stage as ProbeDiagnostic['stage'],
    ...(typeof event.failure === 'string' && probeFailures.has(event.failure) ? { failure: event.failure as ProbeDiagnostic['failure'] } : {}),
    ...(typeof event.tool === 'string' && tools.has(event.tool) ? { tool: event.tool as ProbeDiagnostic['tool'] } : {}) };
}

/** Dependency stdout/stderr terminate here, not at the host console. No shell,
 * inherited environment, raw IPC forwarding, or global console replacement. */
export async function containedProbe(entry: URL, args: string[], cwd: string, env: Record<string, string>,
  diagnostic: (event: ProbeDiagnostic) => void, deadlineMs = 45_000): Promise<boolean> {
  const child = fork(fileURLToPath(entry), args, { cwd, env, detached: true,
    execArgv: ['--import', createRequire(import.meta.url).resolve('tsx/esm')], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });

  const kill = () => {
    if (!child.pid) return;

    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* Already exited; no raw error output. */ }
  };

  const stop = () => kill();

  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  return await new Promise<boolean>(resolve => {
    let settled = false;

    const finish = (success: boolean) => {
      if (settled) return;

      settled = true;
      clearTimeout(timer);
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
      kill();
      resolve(success);
    };

    const timer = setTimeout(() => {
      diagnostic({ stage: 'supervisor-failed', failure: 'supervisor-deadline' });
      finish(false);
    }, deadlineMs);

    child.on('message', value => {
      if (settled) return;

      const event = safeDiagnostic(value);

      if (event) diagnostic(event);
    });
    child.once('error', () => finish(false));
    child.once('exit', code => finish(code === 0));
  });
}
