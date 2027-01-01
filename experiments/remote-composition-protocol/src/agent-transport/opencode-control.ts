import { toolDefinition, type AnyTextAdapter, type ChatMiddleware } from '@tanstack/ai';
import { defineHarness, type HarnessRunContext } from '@tanstack/ai-harness';
import { opencodeText } from '@tanstack/ai-opencode';
import { z } from 'zod';
import { boundBridge } from './qualification.js';

import type { OpencodeControlStage } from './opencode-control-diagnostic.js';

/** This installed adapter has no native idle/abort-ack observation seam. Do not
 * promote local cancellation or RUN_FINISHED into remote quiescence evidence. */
export const opencodeControlGap = {
  adapter: '@tanstack/ai-opencode 1.2.1',
  nativeTarget: 'OpenCode 1.19.6 (parent must verify image executable)',
  nativeAbortAcknowledgement: false,
  nativeIdleObservable: false,
  continuationAdmitted: false,
  nativeSteering: false,
} as const;

export class OpencodeControlBoundary {
  private operation?: string;
  private session?: string;
  private invalid = false;
  private held = false;
  private release!: () => void;
  private signalActive!: () => void;
  readonly active = new Promise<void>(resolve => { this.signalActive = resolve; });
  private readonly barrier = new Promise<void>(resolve => { this.release = resolve; });
  constructor(readonly emit: (stage: OpencodeControlStage) => void) {}
  begin(id: string) {
    if (this.operation || !id) this.reject();

    this.operation = id;
  }
  private reject(): never {
    this.invalid = true;
    this.emit('oc-evidence-rejected');

    throw Error('OpenCode control evidence rejected');
  }
  observe(id: string, value: unknown) {
    const parsed = z.object({ sessionId: z.string().min(1).refine(id => Boolean(id.trim())) }).strict().safeParse(value);

    if (this.invalid || id !== this.operation || !parsed.success || (this.session && this.session !== parsed.data.sessionId)) this.reject();

    this.session = parsed.data.sessionId;
    this.emit('oc-session');
  }
  async hold(id: string, args: unknown) {
    if (this.invalid || id !== this.operation || !this.session || this.held || !z.object({}).strict().safeParse(args).success) this.reject();

    this.held = true;
    this.emit('oc-active');
    this.signalActive();
    await this.barrier;

    return 'interrupted probe barrier released; never repeat';
  }
  releaseBarrier() { this.release(); }
  assertActive() { if (this.invalid || !this.held || !this.session) this.reject(); }
}

/** Native TanStack Harness + bound host bridge; no direct SDK replacement path. */
export function opencodeControlRole(boundary: OpencodeControlBoundary, middleware: ChatMiddleware<HarnessRunContext>[],
  adapter: AnyTextAdapter = opencodeText('qualification/gpt-6.1-sol', { directory: '/workspace', hostname: '0.0.0.0',
    onPermissionRequest: request => {
      if (request.type === 'tanstack_hold_active' || request.type === 'hold_active') return 'once';

      boundary.emit('oc-permission-denied');

      return 'reject';
    },
  })) {
  const observe: ChatMiddleware<HarnessRunContext> = {
    name: 'opencode-control-original-session',
    onChunk(ctx, chunk) {
      if (chunk.type === 'CUSTOM' && chunk.name === 'opencode.session-id') boundary.observe(ctx.context.run.runId, chunk.value);
    },
  };

  return defineHarness({ name: 'opencode-active-control', adapter,
    systemPrompts: ['Call hold_active exactly once with {} now. Use no other tools, files, commands, delegation or network. Do not repeat after interruption.'],
    middleware: [...middleware, boundBridge(), observe],
    tools: [toolDefinition({ name: 'hold_active', description: 'Harmless single-use active-turn barrier.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } })
      .server<HarnessRunContext>((args, ctx) => boundary.hold(ctx.context.run.runId, args))],
  });
}

type ActiveTurn = PromiseLike<unknown> & { id: string; cancel(): Promise<{ status: string }>; status(): string };

/** Never queues continuation, retries an uncertain cancel, or infers native idle.
 * The result is deliberately unqualified until the installed native seam changes. */
export async function runOpencodeControl(turn: ActiveTurn, boundary: OpencodeControlBoundary): Promise<false> {
  boundary.begin(turn.id);
  const settled = Promise.resolve(turn).then(() => 'settled' as const, () => 'settled' as const);

  try {
    const first = await Promise.race([boundary.active.then(() => 'active' as const), settled]);

    if (first !== 'active') { boundary.emit('oc-before-active-failed');

 return false; }

    boundary.assertActive();
    boundary.emit('oc-interrupt-sent');
    const receipt = await turn.cancel();

    if (receipt.status !== 'accepted') { boundary.emit('oc-cancel-rejected');

 return false; }

    // Harness input acceptance is NOT a native abort acknowledgement.
    boundary.emit('oc-cancel-accepted');
    boundary.releaseBarrier();
    await settled;

    if (!['completed', 'failed', 'cancelled', 'interrupted'].includes(turn.status())) return false;

    boundary.emit('oc-local-terminal');

    if (turn.status() !== 'cancelled') { boundary.emit('oc-local-not-cancelled');

 return false; }

    boundary.emit('oc-native-idle-unobservable');

    return false;
  } finally {
    boundary.releaseBarrier();
  }
}
