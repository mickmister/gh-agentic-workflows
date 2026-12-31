import { startAcpSession } from '@tanstack/ai-acp';
import type { AcpSessionTransport, AcpSessionUpdate } from '@tanstack/ai-acp';
import { classifyProbeFailure, type ProbeFailure } from './probe-diagnostic.js';
import { toolIdentity, type ProbeDiagnostic } from './diagnostics.js';

export const pins = {
  '@tanstack/ai': '1.16.0',
  '@tanstack/ai-harness': '0.10.0',
  '@tanstack/ai-acp': '1.2.3',
  '@zed-industries/claude-code-acp': '0.16.2',
  'claude-agent-sdk': '0.2.44',
  'pi-acp': '0.0.36',
  '@earendil-works/pi-coding-agent': '1.5.2',
} as const;

export const capabilities = {
  evidence: 'installed-source inspection; not live qualification',
  seam: 'startAcpSession(AcpSessionTransport); acpCompatible({ openTransport })',
  nativeTools: 'ACP tool_call updates are observations, not a catalog or invocation API. TanStack handle exposes neither.',
  steering: 'Pi adapter advertises _meta.steering.supported and _session/steering; TanStack handle cannot send it. Claude adapter has no corresponding extension.',
  queue: 'Pi adapter queues concurrent prompts locally; native Pi has steer/follow_up. Claude concurrent prompt readers are not a qualified queue. This probe rejects concurrent turns.',
  interrupt: 'ACP session/cancel; Pi adapter clears pending turns/queue and aborts; Claude adapter calls query.interrupt(). Delivery alone is not acknowledgement of quiescence.',
  handshake: 'TanStack consumes initialize internally; negotiated capabilities/auth methods/agent version are not returned by its handle.',
  toolsBoundary: 'No tools/list or tools/call in the ACP session handle. MCP host-tool projection is a different surface; pi-acp does not wire supplied MCP servers to Pi.',
  persistence: 'No workflow/store integration here. PostgreSQL/PGlite remains the reference.',
} as const;

export class ProbeError extends Error {
  constructor(readonly code: 'deadline' | 'busy' | 'closed' | 'update-limit' | 'transport' | 'response-unverified', readonly failure: ProbeFailure = code === 'deadline' ? 'probe-deadline' : 'unknown') {
    super(`Agent transport probe: ${code}`);
  }
}

/** A bound is local: timeout is not proof that remote work stopped. */
export async function bounded<T>(work: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ProbeError('deadline')), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export interface ProbeOptions {
  transport: AcpSessionTransport;
  cwd: string;
  deadlineMs?: number;
  cleanupMs?: number;
  maxUpdates?: number;
  diagnostic?: (event: ProbeDiagnostic) => void;
  /** Controlled smoke only: compare incrementally, never retain response text. */
  expectedResponse?: string;
}

/** No spawn, auth lookup, filesystem access, inferred native catalog, or vendor extension. */
export async function openProbe(options: ProbeOptions) {
  const deadlineMs = options.deadlineMs ?? 30_000;
  const cleanupMs = options.cleanupMs ?? 2_000;
  const maxUpdates = options.maxUpdates ?? 256;

  for (const value of [deadlineMs, cleanupMs, maxUpdates]) {
    if (!Number.isSafeInteger(value) || value < 1 || value > 120_000) {
      throw new RangeError('Probe bounds must be integers in [1, 120000]');
    }
  }

  const diagnostic = (event: ProbeDiagnostic) => { options.diagnostic?.(event); };

  let closed = false;
  let busy = false;
  let updates = 0;
  let toolCalls = 0;
  let toolUpdates = 0;
  let responseOffset = 0;
  let responseMismatch = false;
  let cleanup: Promise<void> | undefined;
  let failure: ProbeError | undefined;
  let rejectFailure!: (error: ProbeError) => void;
  const failed = new Promise<never>((_, reject) => { rejectFailure = reject; });

  // Idle failure must not produce an unhandled rejection.
  void failed.catch(() => undefined);

  const dispose = () => {
    if (!closed) diagnostic({ stage: 'dispose' });

    closed = true;
    cleanup ??= bounded(Promise.resolve().then(() => options.transport.kind === 'stream'
      ? options.transport.dispose()
      : options.transport.process.kill()), cleanupMs);

    return cleanup;
  };

  // startAcpSession can also tear down after failure: make teardown idempotent.
  const transport: AcpSessionTransport = options.transport.kind === 'stream'
    ? { ...options.transport, dispose }
    : { ...options.transport, process: { ...options.transport.process, kill: dispose } };

  let session;

  diagnostic({ stage: 'session-start' });

  try {
    session = await bounded(Promise.race([startAcpSession({
      transport,
      cwd: options.cwd,
      onPermissionRequest: () => {
        diagnostic({ stage: 'permission-denied' });

        return { outcome: 'cancelled' };
      },
      onUpdate: (update: AcpSessionUpdate) => {
        if (closed) return;

        updates++;

        if (options.expectedResponse !== undefined && update.sessionUpdate === 'agent_message_chunk') {
          if (update.content.type !== 'text' || typeof update.content.text !== 'string') responseMismatch = true;
          else {
            const text = update.content.text;

            if (text !== options.expectedResponse.slice(responseOffset, responseOffset + text.length)) responseMismatch = true;

            responseOffset = Math.min(options.expectedResponse.length + 1, responseOffset + text.length);
          }
        }

        if (update.sessionUpdate === 'tool_call') {
          toolCalls++;
          // ACP title/kind are not reliable native identities; do not retain them.
          diagnostic({ stage: 'tool-observed', tool: toolIdentity(undefined) });
        }

        if (update.sessionUpdate === 'tool_call_update') toolUpdates++;

        if (updates > maxUpdates && !failure) {
          failure = new ProbeError('update-limit');
          rejectFailure(failure);
          void dispose().catch(() => undefined);
        }
      },
    }), failed]), deadlineMs);
    diagnostic({ stage: 'session-ready' });
  } catch (error) {
    diagnostic({ stage: 'session-failed', failure: error instanceof ProbeError ? error.failure : classifyProbeFailure(error) });
    await dispose().catch(() => undefined);

    throw error instanceof ProbeError ? error : new ProbeError('transport', classifyProbeFailure(error));
  }

  return {
    async prompt(text: string) {
      if (failure) throw failure;

      if (closed) throw new ProbeError('closed');

      if (busy) throw new ProbeError('busy');

      if (text.length < 1 || text.length > 4096) throw new RangeError('Prompt length must be 1..4096');

      if (updates > maxUpdates) throw new ProbeError('update-limit');

      busy = true;
      responseOffset = 0;
      responseMismatch = false;
      diagnostic({ stage: 'prompt-start' });

      try {
        const result = await bounded(Promise.race([session.prompt(text), failed]), deadlineMs);

        if (options.expectedResponse !== undefined && (result.stopReason !== 'end_turn' || responseMismatch
          || responseOffset !== options.expectedResponse.length || toolCalls > 0)) {
          throw new ProbeError('response-unverified', 'response-unverified');
        }

        diagnostic({ stage: 'prompt-completed' });

        return { stopReason: result.stopReason, updates, toolCalls, toolUpdates };
      } catch (error) {
        diagnostic({ stage: 'prompt-failed', failure: error instanceof ProbeError ? error.failure : classifyProbeFailure(error) });
        await dispose().catch(() => undefined);

        // Do not leak provider errors, stderr, prompts, tokens or tool arguments.
        throw error instanceof ProbeError ? error : new ProbeError('transport', classifyProbeFailure(error));
      } finally {
        busy = false;
      }
    },
    async cancel() {
      if (failure) throw failure;

      if (closed) throw new ProbeError('closed');

      diagnostic({ stage: 'cancel-start' });

      try {
        await bounded(Promise.race([session.cancel(), failed]), deadlineMs);
      } catch {
        await dispose().catch(() => undefined);

        throw new ProbeError('transport');
      }
    },
    dispose,
  };
}
