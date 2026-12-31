import { toolDefinition, type ChatMiddleware, type AnyTextAdapter } from '@tanstack/ai';
import { defineHarness, definePlugin, type HarnessRunContext } from '@tanstack/ai-harness';
import { opencodeText } from '@tanstack/ai-opencode';
import { z } from 'zod';
import { ToolBridgeProvisionerCapability, provideToolBridgeProvisioner, nodeHttpBridgeProvisioner, type ToolBridgeProvisioner } from '@tanstack/ai-sandbox';
import { toolIdentity, toolResultStage, type ToolResultStage, type Stage, type ToolIdentity } from './diagnostics.js';

export const qualificationCapabilities = {
  basis: 'installed @tanstack/ai-opencode 1.2.1 source; live qualification required',
  hostTools: 'MCP bridge invokes server execute with call arguments and Harness context',
  nativeSteering: false,
  interruptContinuation: 'abort through turn.cancel; only continue after terminal status; not native steering',
  resume: 'sessionId model option; replacement session is rejected by this fixture',
  skills: 'workspace fileSkill AGENTS.md is loaded natively; named/git projector warns and skips',
  durability: 'no journal/attach; in-process continuity only',
  claude: 'ACP cancel available; public TanStack ACP handle lacks host tools and native steering. Native SDK qualification remains required.',
} as const;

export const submissionSchema = z.strictObject({ phase: z.enum(['main', 'resume', 'interview']), marker: z.string().min(1).max(200) });
export type Receipt = z.infer<typeof submissionSchema> & { role: string; operationId: string; sessionId: string; tool: string };
export type Event = { order: number; operationId: string; kind: Stage; tool?: ToolIdentity };

/** Authority comes from the active Harness operation, never IDs supplied by the model. */
export class QualificationBoundary {
  readonly receipts: Receipt[] = [];
  readonly events: Event[] = [];
  sessionId?: string;
  private active?: { id: string; phase: 'main' | 'resume' | 'interview'; submitted: boolean; observed: boolean; calls: Map<string, ToolIdentity> };

  constructor(readonly role: string, private readonly marker: string) {}

  begin(id: string, phase: 'main' | 'resume' | 'interview') {
    if (this.active) throw Error('Turn already active');

    if (phase !== 'main' && !this.sessionId) throw Error('Original session required');

    this.active = { id, phase, submitted: false, observed: false, calls: new Map() };
    this.record(id, 'admitted');
  }

  record(id: string, kind: Stage, tool?: ToolIdentity) {
    // Only retain operation IDs already bound by host admission, never unknown inputs.
    if (this.active?.id !== id) return;

    this.events.push({ order: this.events.length + 1, operationId: id, kind, ...(tool ? { tool } : {}) });
  }

  toolStart(id: string, callId: string, name: unknown) {
    if (this.active?.id !== id) return;

    const tool = toolIdentity(name);
    const prior = this.active.calls.get(callId);

    // Conflicting reuse cannot upgrade an unknown or misidentify a result.
    this.active.calls.set(callId, prior === undefined || prior === tool ? tool : 'unknown');
    this.record(id, 'TOOL_CALL_START', tool);
  }

  toolResult(id: string, callId: string, result: ToolResultStage) {
    if (this.active?.id !== id) return;

    const tool = this.active.calls.get(callId) ?? 'unknown';

    this.active.calls.delete(callId);
    this.record(id, result, tool);
  }

  permission(allowed: boolean, tool: ToolIdentity) {
    if (this.active) this.record(this.active.id, allowed ? 'permission-allow' : 'permission-deny', tool);
  }

  observe(id: string, sessionId: string) {
    if (!this.active || this.active.id !== id || !sessionId || (this.sessionId && this.sessionId !== sessionId)) throw Error('Original session changed or inactive');

    this.sessionId = sessionId;
    this.active.observed = true;
    this.record(id, 'native-session');
  }

  accept(id: string, role: string, tool: string, input: unknown) {
    const pending = this.active;
    const boundId = pending?.id;

    if (boundId) this.record(boundId, 'bridge-execute', toolIdentity(tool));

    const reject = (category: Stage): never => {
      if (boundId) this.record(boundId, category, toolIdentity(tool));

      throw Error('Submission binding rejected');
    };

    const parsed = submissionSchema.safeParse(input);

    if (!parsed.success) reject('reject-schema');

    const value = parsed.data!;

    if (!pending || pending.id !== id) reject('reject-operation');

    if (!pending!.observed) reject('reject-session');

    if (role !== this.role || tool !== `submit_${this.role}`) reject('reject-role-tool');

    if (pending!.submitted) reject('reject-duplicate');

    if (value.phase !== pending!.phase) reject('reject-phase');

    if (value.marker !== this.marker) reject('reject-marker');

    const receipt = { ...value, role, operationId: id, sessionId: this.sessionId!, tool };

    pending!.submitted = true;
    this.receipts.push(receipt);
    this.record(id, 'typed-tool-receipt');

    return { accepted: true, phase: value.phase };
  }

  finish(id: string, completed: boolean) {
    const pending = this.active;

    if (!pending || pending.id !== id) throw Error('Inactive operation');

    this.record(id, completed ? 'completed' : 'failed');
    this.active = undefined;

    if (!completed || !pending.submitted || !pending.observed) throw Error('Missing completed tool submission');
  }
}

/** Ordinary native role configuration: adapter, instructions, middleware, tools and plugin. */
export function qualificationRole(boundary: QualificationBoundary, middleware: ChatMiddleware<HarnessRunContext>[],
  adapter: AnyTextAdapter = opencodeText('qualification/gpt-6.1-sol', { directory: '/workspace', hostname: '0.0.0.0',
    onPermissionRequest: request => {
      const tool = toolIdentity(request.type);
      const allowed = request.type === `tanstack_submit_${boundary.role}` || request.type === `submit_${boundary.role}`
        || (request.type === 'read' && ['/workspace/AGENTS.md', 'AGENTS.md'].includes(request.title));

      boundary.permission(allowed, tool);

      return allowed ? 'once' : 'reject';
    },
  })) {
  const continuity = definePlugin({
    name: `qualification/${boundary.role}`,
    setup() {
      const session: ChatMiddleware<HarnessRunContext> = {
        name: 'original-session',
        onConfig(_ctx, config) {
          if (boundary.sessionId) return { modelOptions: { ...config.modelOptions, sessionId: boundary.sessionId } };
        },
        onChunk(ctx, chunk) {
          const id = ctx.context.run.runId;

          if (chunk.type === 'CUSTOM' && chunk.name === 'opencode.session-id') {
            boundary.observe(id, z.object({ sessionId: z.string().min(1) }).parse(chunk.value).sessionId);
          } else if (chunk.type === 'TOOL_CALL_START') {
            boundary.toolStart(id, chunk.toolCallId, chunk.toolCallName);
          } else if (chunk.type === 'TOOL_CALL_RESULT') {
            // Unresolved calls synthesize a marker without output-error. Inspect
            // only for that exact marker; never retain content in diagnostics.
            boundary.toolResult(id, chunk.toolCallId, toolResultStage('state' in chunk ? chunk.state : undefined, chunk.content));
          } else if (chunk.type === 'RUN_STARTED' || chunk.type === 'RUN_FINISHED' || chunk.type === 'RUN_ERROR') {
            boundary.record(id, chunk.type);
          }
        },
      };

      return { middleware: [session] };
    },
  });

  return defineHarness({
    name: `qualification-${boundary.role}`,
    adapter,
    systemPrompts: [`You are the ${boundary.role}. Read AGENTS.md. Use only your submit_${boundary.role} host tool with the current phase and skill marker. Do not delegate, run commands, access network or edit files. Final text is not a submission.`],
    middleware: [...middleware, boundBridge()],
    plugins: () => [continuity],
    tools: [toolDefinition({ name: `submit_${boundary.role}`, description: 'Submit the current qualification phase using the marker from AGENTS.md.', inputSchema: z.toJSONSchema(submissionSchema) })
      .server<HarnessRunContext>((args, ctx) => boundary.accept(ctx.context.run.runId, boundary.role, `submit_${boundary.role}`, args))],
  });
}

/** Installed AI streamOptions omit context. Bind the trusted middleware context at
 * the public bridge-provisioner seam, never via model options or model input. */
export function boundBridge(delegate: ToolBridgeProvisioner = nodeHttpBridgeProvisioner): ChatMiddleware<HarnessRunContext> {
  return {
    name: 'qualification-bound-bridge',
    provides: [ToolBridgeProvisionerCapability],
    setup(ctx) {
      const context = ctx.context;

      provideToolBridgeProvisioner(ctx, {
        provision: (tools, options) => delegate.provision(tools, { ...options, context }),
      });
    },
  };
}

/** Contains environment references, never credential bytes. */
export function endpointConfig(env: NodeJS.ProcessEnv) {
  const url = new URL(env.INFERENCE_BASE_URL ?? '');

  url.pathname = url.pathname.replace(/\/chat\/completions\/?$/, '').replace(/\/$/, '') || '/';

  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error('Invalid endpoint URL');

  if (!env.INFERENCE_API_KEY?.trim()) throw Error('Explicit INFERENCE_API_KEY required');

  if (Boolean(env.CF_ACCESS_CLIENT_ID) !== Boolean(env.CF_ACCESS_CLIENT_SECRET)) throw Error('CF Access headers must be paired');

  return {
    enabled_providers: ['qualification'], model: 'qualification/gpt-6.1-sol',
    provider: { qualification: { npm: '@ai-sdk/openai-compatible', name: 'Explicit qualification endpoint',
      options: { baseURL: url.href.replace(/\/$/, ''), apiKey: '{env:INFERENCE_API_KEY}',
        ...(env.CF_ACCESS_CLIENT_ID ? { headers: { 'CF-Access-Client-Id': '{env:CF_ACCESS_CLIENT_ID}', 'CF-Access-Client-Secret': '{env:CF_ACCESS_CLIENT_SECRET}' } } : {}) },
      models: { 'gpt-6.1-sol': { name: 'gpt-6.1-sol' } } } },
    // Native read is path-scoped: the file-only marker must remain reachable.
    permission: { '*': 'deny', read: { '*': 'deny', '/workspace/AGENTS.md': 'allow', 'AGENTS.md': 'allow' },
      tanstack_submit_author: 'allow', tanstack_submit_auditor: 'allow' },
  };
}
