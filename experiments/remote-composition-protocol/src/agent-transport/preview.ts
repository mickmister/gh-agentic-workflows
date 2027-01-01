import { isAbsolute } from 'node:path';
import { createSdkMcpServer, type Options } from '@anthropic-ai/claude-agent-sdk';
import { toolDefinition, type AnyTextAdapter, type ChatMiddleware } from '@tanstack/ai';
import { defineHarness, type HarnessHost, type HarnessRunContext } from '@tanstack/ai-harness';
import { z } from 'zod';
import { z as sdkZod } from 'zod/v3';
import { boundBridge } from './qualification.js';
import { withSandbox, type SandboxDefinition } from '@tanstack/ai-sandbox';
import { validatePreviewManaged } from './preview-managed-validation.js';

const text = z.string().min(1);
const sha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const workSchema = z.strictObject({ runId: text, cwd: text.refine(isAbsolute), repo: text, base: sha });
const changesSchema = z.strictObject({ taskId: text, changes: z.array(z.strictObject({ repo: text, base: sha, commits: z.array(sha).min(1) })).length(1) });
const candidateSchema = z.strictObject({ work: workSchema, changes: changesSchema, commit: sha });
const checkSchema = z.strictObject({ ok: z.boolean(), commit: sha, summary: z.string() });
const reviewSchema = z.strictObject({ decision: z.enum(['approve', 'revise']), commit: sha, feedback: z.string() });

export type Work = z.infer<typeof workSchema>;
export type Changes = z.infer<typeof changesSchema>;
export type Candidate = z.infer<typeof candidateSchema>;
export type Check = z.infer<typeof checkSchema>;
export type Review = z.infer<typeof reviewSchema>;
export type PreviewRole = 'implementer' | 'reviewer';

/** Deployment selects the exact models; this module never selects or substitutes one. */
export const previewRoles = {
  implementer: { transport: 'claude-first-party-sdk', tool: 'submit_implementation', instructions: 'Implement the task in the trusted working directory. Preserve the full ordered changes series across repairs. Submit via submit_implementation with result {taskId, changes:[{repo,base,commits}]} using the original base and complete ordered commit list. Never delegate. Text is not a submission.' },
  reviewer: { transport: 'tanstack-opencode', tool: 'submit_review', instructions: 'Independently review the exact candidate and check. Submit via submit_review with result {decision:"approve"|"revise",commit,feedback} for the exact candidate SHA. Never edit, delegate or integrate. Text is not approval.' },
} as const;

const envelope = z.strictObject({ runId: text, operationId: text, role: z.enum(['implementer', 'reviewer']), sessionId: text,
  tool: text, candidate: sha.nullable() });
const implementationInput = envelope.extend({ role: z.literal('implementer'), tool: z.literal('submit_implementation'), candidate: z.null(), result: changesSchema });
const reviewInput = envelope.extend({ role: z.literal('reviewer'), tool: z.literal('submit_review'), candidate: sha, result: reviewSchema });
const submissionSchema = (role: PreviewRole) => role === 'implementer' ? implementationInput : reviewInput;

type Binding = z.infer<typeof envelope>;

/** Pending tool INPUT has no authority until the original native turn settles.
 * Any invalid attempt poisons this instance; uncertain effects are never replayed. */
export class PreviewSubmission {
  private pending: Changes | Review | undefined;
  private observed = false;
  private invalid = false;
  constructor(readonly binding: Binding, private readonly work: Work) {}
  observe(sessionId: string) {
    if (sessionId !== this.binding.sessionId || this.observed) this.reject();

    this.observed = true;
  }
  reject(): never {
    this.invalid = true;

    throw Error('Preview submission rejected');
  }
  submit(binding: Binding, input: unknown) {
    try {
      const value = submissionSchema(this.binding.role).parse(input);

      if (this.invalid || !this.observed || this.pending) this.reject();

      for (const key of ['runId', 'operationId', 'role', 'sessionId', 'tool', 'candidate'] as const) {
        if (binding[key] !== this.binding[key] || value[key] !== this.binding[key]) this.reject();
      }

      if (value.result === undefined) this.reject();

      if (this.binding.role === 'implementer') {
        const changes = changesSchema.parse(value.result);
        const change = changes.changes[0];

        if (changes.taskId !== this.work.runId || change.repo !== this.work.repo || change.base !== this.work.base
          || change.commits.includes(this.work.base) || new Set(change.commits).size !== change.commits.length) this.reject();

        this.pending = changes;
      } else {
        const review = reviewSchema.parse(value.result);

        if (review.commit !== this.binding.candidate) this.reject();

        this.pending = review;
      }

      return { accepted: true };
    } catch {
      return this.reject();
    }
  }
  finish(sessionId: string, completed: boolean) {
    if (this.invalid || !completed || !this.observed || sessionId !== this.binding.sessionId || !this.pending) this.reject();

    const result = this.pending;

    this.pending = undefined;
    this.invalid = true;

    return result;
  }
}

export function previewTool(boundary: PreviewSubmission) {
  const binding = boundary.binding;

  return toolDefinition({ name: binding.tool, description: 'Submit the exact admitted envelope and typed result.', inputSchema: z.toJSONSchema(submissionSchema(binding.role)) })
    .server<HarnessRunContext>((input, ctx) => boundary.submit({ ...binding, operationId: ctx.context.run.runId }, input));
}

/** Public first-party SDK MCP registration, with strict INPUT parsing shared with Harness. */
export function previewSdkTools(boundary: PreviewSubmission) {
  if (boundary.binding.role !== 'implementer' || boundary.binding.tool !== 'submit_implementation') throw Error('Claude implementation binding required');

  const server = createSdkMcpServer({ name: 'preview', tools: [] });
  const register = server.instance.registerTool.bind(server.instance) as unknown as
    (name: string, config: { description: string; inputSchema: sdkZod.ZodTypeAny }, callback: (input: unknown) => Promise<{ isError?: boolean; content: { type: 'text'; text: string }[] }>) => unknown;

  const sdkText = sdkZod.string().min(1);
  const sdkSha = sdkZod.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
  const inputSchema = sdkZod.object({
    runId: sdkText, operationId: sdkText, role: sdkZod.literal('implementer'), sessionId: sdkText,
    tool: sdkZod.literal('submit_implementation'), candidate: sdkZod.null(),
    result: sdkZod.object({ taskId: sdkText, changes: sdkZod.array(sdkZod.object({ repo: sdkText, base: sdkSha, commits: sdkZod.array(sdkSha).min(1) }).strict()).length(1) }).strict(),
  }).strict();

  const dispatch = async (input: unknown): Promise<{ isError?: boolean; content: { type: 'text'; text: string }[] }> => {
    try {
      boundary.submit(boundary.binding, input);

      return { content: [{ type: 'text', text: 'accepted pending successful turn' }] };
    } catch {
      return { isError: true, content: [{ type: 'text', text: 'rejected' }] };
    }
  };

  register(boundary.binding.tool, { description: 'Submit Changes: taskId and one repo/base/ordered commits entry, with exact admitted envelope.', inputSchema }, dispatch);
  // Public low-level handler observes arguments before McpServer validation.
  // Registration still advertises the strict schema; boundary owns parsing so
  // malformed duplicates cannot bypass invalidation in a pre-callback validator.
  const setHandler = server.instance.server.setRequestHandler.bind(server.instance.server) as unknown as
    (schema: sdkZod.ZodTypeAny, handler: (request: { params?: unknown }) => Promise<{ isError?: boolean; content: { type: 'text'; text: string }[] }>) => void;

  setHandler(sdkZod.object({ method: sdkZod.literal('tools/call'), params: sdkZod.unknown().optional() }), async request => {
    // Standard MCP metadata (including Claude tool-use IDs) is transport-only.
    // Never merge it into the admitted binding or submitted arguments.
    const parsed = sdkZod.object({ name: sdkZod.literal(boundary.binding.tool), arguments: sdkZod.unknown(),
      _meta: sdkZod.record(sdkZod.unknown()).optional(),
    }).strict().safeParse(request.params);

    if (!parsed.success) {
      try { boundary.reject(); } catch { /* Return a bounded tool error. */ }

      return { isError: true, content: [{ type: 'text' as const, text: 'rejected' }] };
    }

    return dispatch(parsed.data.arguments);
  });

  return server;
}

export type SdkQuery = (args: { prompt: string; options: Options }) => AsyncIterable<unknown>;
export type PreviewProvision = {
  /** Trusted worker must establish filesystem, process, credential and network isolation FIRST.
   * This declaration is an admission contract, not an isolation implementation. */
  isolation: 'established';
  cwd: string;
  implementer: { sessionId: string; model: string; query: SdkQuery; options: Options;
    /** Explicit first-run route. Omitted means an externally existing session. */
    start?: 'new' | 'existing'; };
  reviewer: { sessionId: string; model: string; adapter: AnyTextAdapter; host: Pick<HarnessHost, 'open'>;
    /** Allocation directory, retained when using provisionPreviewOpenCode. */
    directory?: string;
    sandbox?: SandboxDefinition };
  /** Separate provisioned native sessions; host tools are removed for interviews.
   * Worker must also deny native tools in the reviewer sandbox/configuration. */
  interviews: { implementerSessionId: string; reviewerSessionId: string; implementerStart?: 'new' | 'existing'; reviewerAdapter?: AnyTextAdapter; reviewerSandbox?: SandboxDefinition };
};

/** Native SDK distinguishes creation with a caller-chosen UUID from resume.
 * This does not allocate isolation, credentials or a native process. Existing
 * sessions remain an explicit external provisioning responsibility. */
export function previewClaudeConversationOptions(options: Options, sessionId: string, start: 'new' | 'existing' = 'existing'): Options {
  if (!sessionId || !['new', 'existing'].includes(start) || (start === 'new' && !z.uuid().safeParse(sessionId).success)
    || options.sessionId !== undefined || options.resume !== undefined || options.continue !== undefined
    || options.forkSession !== undefined || options.resumeSessionAt !== undefined || options.persistSession === false
    || options.fallbackModel !== undefined
    // SDK appends extraArgs after typed options; these must not override the
    // trusted model or enable a fallback on either main or interview turns.
    || Object.keys(options.extraArgs ?? {}).some(key => /session|resume|continue|fork|model/i.test(key))) throw Error('Conflicting Claude conversation provisioning');

  // SDK mutates its env input; never give it the frozen host.ts launch binding.
  return { ...options, ...(options.env ? { env: { ...options.env } } : {}), persistSession: true,
    ...(start === 'new' ? { sessionId } : { resume: sessionId }),
  };
}

async function sdkTurn(stream: AsyncIterable<unknown>, boundary: PreviewSubmission, signal: AbortSignal) {
  let terminal = false;

  for await (const raw of stream) {
    signal.throwIfAborted();
    const message = z.object({ type: text }).passthrough().parse(raw);

    if (terminal) throw Error('Message after terminal');

    if (message.type === 'system' && message.subtype === 'init') boundary.observe(text.parse(message.session_id));

    if (message.type === 'result') {
      if (message.subtype !== 'success' || message.is_error !== false || message.session_id !== boundary.binding.sessionId) throw Error('Unsuccessful SDK turn');

      terminal = true;
    }
  }

  signal.throwIfAborted();

  return boundary.finish(boundary.binding.sessionId, terminal);
}

/** Worker-owned in-process role instances, not workflow journal state. On any error
 * discard the worker after inspection; there is deliberately no retry/replay here. */
export function createPreviewAgents(source: PreviewProvision) {
  // Snapshot caller assembly before retaining it across asynchronous turns. Native
  // adapter/provider internals remain trusted; bindings cannot be replaced later.
  const provision = source && { ...source,
    implementer: source.implementer && { ...source.implementer },
    reviewer: source.reviewer && { ...source.reviewer,
      host: source.reviewer.host && { open: source.reviewer.host.open.bind(source.reviewer.host) },
      sandbox: source.reviewer.sandbox },
    interviews: source.interviews && { ...source.interviews },
  };

  // Managed definitions retain their construction-time immutable capability.
  if (source?.reviewer?.sandbox && source.reviewer.sandbox === source.interviews?.reviewerSandbox) throw Error('Distinct managed sandboxes required');

  if (!provision || provision.isolation !== 'established' || !isAbsolute(provision.cwd)
    || !provision.implementer?.sessionId || !provision.implementer.model || !provision.implementer.query
    || !provision.reviewer?.sessionId || !provision.reviewer.model || !provision.reviewer.adapter || !provision.reviewer.host
    || provision.reviewer.adapter.name !== 'opencode' || provision.reviewer.adapter.model !== provision.reviewer.model
    || (provision.interviews?.reviewerAdapter !== undefined && (provision.interviews.reviewerAdapter.name !== 'opencode'
      || provision.interviews.reviewerAdapter.model !== provision.reviewer.model))
    || provision.implementer.options.fallbackModel !== undefined
    || !provision.interviews?.implementerSessionId || !provision.interviews.reviewerSessionId
    || new Set([provision.implementer.sessionId, provision.reviewer.sessionId, provision.interviews.implementerSessionId,
      provision.interviews.reviewerSessionId]).size !== 4) throw Error('Explicit isolated native provisioning required');

  // Legacy hosts have no allocation declaration. When present it is binding,
  // and BOTH public adapter defaults must agree; never inspect private config.
  const mainSandbox = provision.reviewer.sandbox;
  const interviewSandbox = provision.interviews.reviewerSandbox;

  const validateManaged = () => {
    validatePreviewManaged({ cwd: provision.cwd, model: provision.reviewer.model,
      reviewer: provision.reviewer, interview: { sandbox: interviewSandbox,
        adapter: provision.interviews.reviewerAdapter, sessionId: provision.interviews.reviewerSessionId } });
  };

  validateManaged();

  const reviewerMiddleware: ChatMiddleware<HarnessRunContext>[] = mainSandbox ? [withSandbox(mainSandbox)] : [];
  const interviewMiddleware: ChatMiddleware<HarnessRunContext>[] = interviewSandbox ? [withSandbox(interviewSandbox)] : [];
  const allocatedDirectory = provision.reviewer.directory;
  const adapters = [provision.reviewer.adapter, provision.interviews.reviewerAdapter ?? provision.reviewer.adapter];

  if ((allocatedDirectory !== undefined && allocatedDirectory !== provision.cwd)
    || adapters.some(adapter => {
      const directory = adapter.defaultModelOptions?.directory;

      return allocatedDirectory !== undefined ? directory !== allocatedDirectory
        : directory !== undefined && directory !== provision.cwd;
    })) throw Error('OpenCode directory disagrees with trusted workspace');

  // Validate routes before dispatch. No automatic fallback from missing history.
  previewClaudeConversationOptions(provision.implementer.options, provision.implementer.sessionId, provision.implementer.start);
  previewClaudeConversationOptions(provision.implementer.options, provision.interviews.implementerSessionId, provision.interviews.implementerStart);
  let implementerStarted = false;
  const used = new Set<string>();
  const previous = new Map<PreviewRole, number>();
  let busy = false;
  let failed = false;
  let runId: string | undefined;
  let original: Work | undefined;
  let series: Changes | undefined;
  let reviewerSession: Awaited<ReturnType<HarnessHost['open']>> | undefined;
  let active: PreviewSubmission | undefined;
  let nativeOperation: string | undefined;
  const interviewed = new Set<PreviewRole>();

  async function execute(role: PreviewRole, work: Work, round: number, candidate: string | null, payload: unknown, signal: AbortSignal) {
    validateManaged();
    signal.throwIfAborted();
    const operationId = JSON.stringify([work.runId, role, round]);

    if (busy || failed || work.cwd !== provision.cwd || (runId && runId !== work.runId) || !Number.isSafeInteger(round) || round < 0
      || (previous.has(role) && round <= previous.get(role)!) || used.has(operationId)
      || (original && JSON.stringify(original) !== JSON.stringify(work))) throw Error('Unexpected preview operation');

    busy = true;
    runId = work.runId;
    original ??= work;
    used.add(operationId);
    previous.set(role, round);
    const binding: Binding = { runId: work.runId, operationId, role, sessionId: provision[role].sessionId, tool: previewRoles[role].tool, candidate };
    const boundary = new PreviewSubmission(binding, work);
    const prompt = `${previewRoles[role].instructions}\nTrusted admission: ${JSON.stringify(binding)}\nTask input: ${JSON.stringify(payload)}`;

    active = boundary;

    try {
      if (role === 'implementer') {
        const server = previewSdkTools(boundary);
        const abortController = new AbortController();
        const cancel = () => abortController.abort();

        signal.addEventListener('abort', cancel, { once: true });

        try {
          signal.throwIfAborted();

          const conversation = previewClaudeConversationOptions(provision.implementer.options, binding.sessionId,
            implementerStarted ? 'existing' : provision.implementer.start);
          const result = await sdkTurn(provision.implementer.query({ prompt, options: { ...conversation,
            cwd: work.cwd, model: provision.implementer.model, abortController,
            allowedTools: [...(provision.implementer.options.allowedTools ?? []), 'mcp__preview__submit_implementation'],
            mcpServers: { ...provision.implementer.options.mcpServers, preview: server },
          } }), boundary, signal);

          implementerStarted = true;

          return result;
        } finally {
          signal.removeEventListener('abort', cancel);
          await server.instance.close();
        }
      }

      if (!reviewerSession) {
        const continuity: ChatMiddleware<HarnessRunContext> = {
          name: 'preview-original-session',
          onConfig(_ctx, config) { return { modelOptions: { ...config.modelOptions, sessionId: provision.reviewer.sessionId, directory: provision.cwd } }; },
          onChunk(ctx, chunk) {
            if (chunk.type === 'CUSTOM' && chunk.name === 'opencode.session-id') {
              if (!active || ctx.context.run.runId !== nativeOperation) throw Error('Wrong reviewer operation');

              active.observe(z.object({ sessionId: text }).parse(chunk.value).sessionId);
            }
          },
        };
        // A stable tool routes through the current admission, not a captured first-turn boundary.
        const tool = toolDefinition({ name: 'submit_review', description: 'Submit Review: decision approve/revise, exact commit and feedback, within admitted envelope.', inputSchema: z.toJSONSchema(reviewInput) })
          .server<HarnessRunContext>((input, ctx) => {
            if (!active) throw Error('No active review operation');

            if (ctx.context.run.runId !== nativeOperation) active.reject();

            return active.submit({ ...active.binding, role: 'reviewer', tool: 'submit_review' }, input);
          });

        reviewerSession = await provision.reviewer.host.open(defineHarness({ name: 'preview-reviewer', adapter: provision.reviewer.adapter,
          systemPrompts: [previewRoles.reviewer.instructions], tools: [tool], middleware: [...reviewerMiddleware, continuity, boundBridge()] }), { threadId: JSON.stringify([work.runId, 'reviewer']) });
      }

      signal.throwIfAborted();
      const turn = reviewerSession.send(prompt, { inputId: operationId });

      nativeOperation = turn.id;

      const cancel = () => { void turn.cancel('Preview cancelled'); };

      signal.addEventListener('abort', cancel, { once: true });

      try {
        if (signal.aborted) cancel();

        await turn;
        signal.throwIfAborted();

        return boundary.finish(binding.sessionId, turn.status() === 'completed');
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    } catch (error) {
      failed = true;

      throw error;
    } finally {
      active = undefined;
      nativeOperation = undefined;
      busy = false;
    }
  }

  return {
    async implement(input: { work: Work; task: string; round: number; feedback: string }, signal: AbortSignal): Promise<Changes> {
      const work = workSchema.parse(input.work);
      const result = changesSchema.parse(await execute('implementer', work, input.round, null, input, signal));

      if (series && series.changes[0].commits.some((commit, index) => result.changes[0].commits[index] !== commit)) {
        failed = true;

        throw Error('Repair discarded prior changes series');
      }

      series = result;

      return result;
    },
    async review(input: { candidate: Candidate; check: Check; task: string; round: number }, signal: AbortSignal): Promise<Review> {
      const candidate = candidateSchema.parse(input.candidate);
      const check = checkSchema.parse(input.check);

      if (check.commit !== candidate.commit || candidate.changes.taskId !== candidate.work.runId
        || candidate.changes.changes[0].repo !== candidate.work.repo || candidate.changes.changes[0].base !== candidate.work.base) throw Error('Candidate/check mismatch');

      return reviewSchema.parse(await execute('reviewer', candidate.work, input.round, candidate.commit, input, signal));
    },
    async interview(input: { runId: string; role: PreviewRole; cwd: string }, signal: AbortSignal): Promise<string> {
      validateManaged();

      if (busy || !runId || input.runId !== runId || input.cwd !== provision.cwd || interviewed.has(input.role)
        || !['implementer', 'reviewer'].includes(input.role)) throw Error('Interview outside original run');

      signal.throwIfAborted();
      interviewed.add(input.role);
      busy = true;
      const prompt = `Retrospective only for ${input.runId}, role ${input.role}. Describe your experience. No tools, edits, decisions or integration. This is separate from the main outcome.`;
      const abortController = new AbortController();
      let cancel = () => abortController.abort();

      signal.addEventListener('abort', cancel, { once: true });

      try {
        if (input.role === 'implementer') {
          let response: string | undefined;
          let observed = false;
          const session = provision.interviews.implementerSessionId;
          const conversation = previewClaudeConversationOptions(provision.implementer.options, session, provision.interviews.implementerStart);
          const stream = provision.implementer.query({ prompt, options: { ...conversation,
            cwd: input.cwd, model: provision.implementer.model, abortController,
            tools: [], allowedTools: [], mcpServers: {}, canUseTool: async () => ({ behavior: 'deny', message: 'No interview tools' }),
          } });

          for await (const raw of stream) {
            signal.throwIfAborted();
            const message = z.object({ type: text }).passthrough().parse(raw);

            if (response !== undefined) throw Error('Message after interview terminal');

            if (message.type === 'system' && message.subtype === 'init') {
              if (observed || message.session_id !== session) throw Error('Wrong interview session');

              observed = true;
            }

            if (message.type === 'result') {
              if (!observed || message.session_id !== session || message.subtype !== 'success' || message.is_error !== false) throw Error('Unsettled interview');

              response = z.string().parse(message.result);
            }
          }

          signal.throwIfAborted();

          if (response === undefined) throw Error('Missing interview terminal');

          return response;
        }

        let observed = false;
        let operation: string | undefined;
        const sessionId = provision.interviews.reviewerSessionId;
        const continuity: ChatMiddleware<HarnessRunContext> = {
          name: 'preview-interview-session',
          onConfig(_ctx, config) { return { modelOptions: { ...config.modelOptions, sessionId, directory: provision.cwd } }; },
          onChunk(ctx, chunk) {
            if (chunk.type === 'CUSTOM' && chunk.name === 'opencode.session-id') {
              if (observed || ctx.context.run.runId !== operation || z.object({ sessionId: text }).parse(chunk.value).sessionId !== sessionId) throw Error('Wrong interview session');

              observed = true;
            }
          },
        };
        const session = await provision.reviewer.host.open(defineHarness({ name: 'preview-reviewer-interview', adapter: provision.interviews.reviewerAdapter ?? provision.reviewer.adapter,
          systemPrompts: ['Retrospective only. No tools or decisions.'], tools: [], middleware: [...interviewMiddleware, continuity] }), { threadId: JSON.stringify([runId, 'reviewer', 'interview']) });

        signal.throwIfAborted();
        const turn = session.send(prompt);

        operation = turn.id;
        signal.removeEventListener('abort', cancel);

        cancel = () => { void turn.cancel('Interview cancelled'); };

        signal.addEventListener('abort', cancel, { once: true });

        if (signal.aborted) cancel();

        const result = await turn;

        signal.throwIfAborted();

        if (!observed || turn.status() !== 'completed') throw Error('Unsettled interview');

        return z.string().parse(result.text);
      } finally {
        signal.removeEventListener('abort', cancel);
        busy = false;
      }
    },
  };
}
