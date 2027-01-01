import { createSdkMcpServer, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { toolDefinition } from '@tanstack/ai';
import { z } from 'zod/v3';
import type { ControlDiagnosticStage } from './control-diagnostic.js';

export type ControlStage = ControlDiagnosticStage | 'active' | 'interrupt-sent' | 'interrupt-ack' | 'terminal' | 'continued' | 'fresh-ack' | 'qualified';
// Node crypto.UUID / SDK native representation: hyphenated 8-4-4-4-12 hex.
const nativeUuid = (id: string) => id.length === 36 && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
// Preserve opaque legacy IDs exactly; valid UUID spellings share one identity.
const messageIdentity = (id: string) => nativeUuid(id) ? id.toLowerCase() : id;
const ackSchema = z.object({ marker: z.string().min(1).max(200) }).strict();

/** Single-use, harmless probe. Not a general control or retry mechanism. */
export class ControlProbe {
  private session?: string;
  private phase: 'initial' | 'active' | 'interrupting' | 'acked' | 'terminal' | 'continued' | 'done' = 'initial';
  private firstResult?: string;
  private initialized = false;
  private continuationSent = false;
  private continuationWork = false;
  private reinitWindow = false;
  private reinitialized = false;
  private invalid = false;
  private readonly messageIds = new Set<string>();
  private readonly toolIds = new Set<string>();
  private readonly resultIds = new Set<string>();
  private readonly initialToolIds = new Set<string>();
  private hostResponse?: string;
  private ackCall?: string;
  private ackResult = false;
  private hostReceipt = false;
  private releaseBarrier!: () => void;
  private signalActive!: () => void;
  readonly active = new Promise<void>(resolve => { this.signalActive = resolve; });
  private readonly barrier = new Promise<void>(resolve => { this.releaseBarrier = resolve; });
  constructor(private marker: string, private emit: (stage: ControlStage) => void) {}
  diagnostic(stage: ControlDiagnosticStage) {
    if (stage === 'control-host-dispatch') {
      this.reinitWindow = false;

      if (this.phase === 'continued') this.continuationWork = true;
    }

    this.emit(stage);
  }
  continuationInputSent() {
    if (this.invalid || this.phase !== 'continued' || this.continuationSent || this.continuationWork || this.hostReceipt || this.ackCall) this.reject('control-reject-admission');

    this.continuationSent = true;
    this.reinitWindow = true;
    this.emit('control-input-sent');
  }
  private reject(stage: ControlDiagnosticStage): never {
    this.emit(stage);

    throw Error('Control evidence rejected');
  }
  async hold(operation: string, args: unknown) {
    if (this.invalid || operation !== 'initial' || this.phase !== 'initial' || !this.session || !z.object({}).strict().safeParse(args).success) this.reject('control-reject-admission');

    this.phase = 'active';
    this.emit('active');
    this.signalActive();
    await this.barrier;

    return 'barrier released; do not repeat';
  }
  interruptSent() {
    if (this.invalid || this.phase !== 'active') this.reject('control-reject-admission');

    this.phase = 'interrupting';
    this.emit('interrupt-sent');
  }
  interruptAck() {
    if (this.invalid || this.phase !== 'interrupting') this.reject('control-reject-admission');

    this.phase = 'acked';
    this.emit('interrupt-ack');
    this.releaseBarrier();
  }
  acknowledge(operation: string, args: unknown) {
    const parsed = ackSchema.safeParse(args);

    if (this.invalid || operation !== 'continuation' || this.phase !== 'continued' || this.hostReceipt || !parsed.success || parsed.data.marker !== this.marker) this.reject('control-reject-host-ack');

    // MCP callbacks carry no native conversation/call identity. This receipt alone
    // is insufficient: observe() independently requires the native call + result.
    this.reinitWindow = false;
    this.hostReceipt = true;
    // This exact response is also returned through the MCP bridge. Native result
    // evidence must match it, not merely omit an error flag.
    this.hostResponse = `accepted:${this.marker}`;
    this.emit('fresh-ack');

    return this.hostResponse;
  }
  observe(raw: unknown): 'terminal' | 'qualified' | undefined {
    if (this.invalid) this.reject('control-reject-invalidated');

    try {
      return this.observeNative(raw);
    } catch {
      this.invalid = true;

      throw Error('Native evidence rejected');
    }
  }
  private observeNative(raw: unknown): 'terminal' | 'qualified' | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) this.reject('control-reject-malformed');

    const m = raw as Record<string, unknown>;

    if (this.phase === 'done') this.reject('control-reject-after-terminal');

    const repeatedInit = this.initialized && m.type === 'system' && m.subtype === 'init';

    if (repeatedInit) {
      // Compare identity before boundary admission: a replacement is never a
      // compatible re-init, even when it arrives in the eligible window.
      if (m.session_id !== this.session) this.reject('control-reject-reinit-session');

      if (this.phase !== 'continued' || !this.continuationSent || !this.reinitWindow || this.reinitialized
        || this.hostReceipt || this.ackCall || this.ackResult) this.reject('control-reject-repeat-init');

      if (typeof m.uuid !== 'string' || !nativeUuid(m.uuid) || this.messageIds.has(messageIdentity(m.uuid))) this.reject('control-reject-reinit-uuid');
    } else if (m.type === 'system' && m.subtype === 'init') {
      if (typeof m.session_id !== 'string' || !m.session_id.trim()) this.reject('control-reject-init-shape');

      this.initialized = true;
      this.session = m.session_id;
      this.emit('control-native-init');
    }

    // Only the very next native observation is eligible; no later reopening.
    this.reinitWindow = false;

    if (this.phase === 'continued') this.continuationWork = true;

    // All public SDK message variants carry session_id. Never ignore an
    // intermediate identity, even on an otherwise unused message variant.
    if (!this.session || m.session_id !== this.session) this.reject('control-reject-session');

    if (('parent_tool_use_id' in m && m.parent_tool_use_id !== null)
      || ((m.type === 'assistant' || m.type === 'user') && m.parent_tool_use_id !== null)) this.reject('control-reject-subagent');

    if ('uuid' in m) {
      if (typeof m.uuid !== 'string' || !m.uuid.trim() || this.messageIds.has(messageIdentity(m.uuid))) this.reject('control-reject-uuid');

      this.messageIds.add(messageIdentity(m.uuid));
    }

    if (repeatedInit) {
      this.reinitialized = true;
      this.emit('control-native-reinit');
    }

    if (m.type === 'assistant' || m.type === 'user') {
      const message = m.message as Record<string, unknown> | undefined;

      if (!message || message.role !== m.type || !Array.isArray(message.content)) this.reject('control-reject-message-shape');

      for (const rawBlock of message.content) {
        if (!rawBlock || typeof rawBlock !== 'object') this.reject('control-reject-block-shape');

        const block = rawBlock as Record<string, unknown>;

        if (block.type === 'tool_use') {
          if (m.type !== 'assistant' || typeof m.uuid !== 'string' || typeof block.id !== 'string' || !block.id.trim()
            || this.toolIds.has(block.id) || this.resultIds.has(block.id)) this.reject('control-reject-call-identity');

          this.toolIds.add(block.id);

          if (this.phase !== 'continued') this.initialToolIds.add(block.id);

          if (block.name === 'mcp__control__acknowledge_control') {
            const parsed = ackSchema.safeParse(block.input);

            if (this.phase !== 'continued' || this.ackCall || !parsed.success || parsed.data.marker !== this.marker) this.reject('control-reject-ack-call');

            this.ackCall = block.id;
            this.emit('control-native-ack-call');
          }
        }

        if (block.type === 'tool_result') {
          // Result references are identities too, in BOTH operations. An orphan
          // cannot later become a fresh call; duplicate results cannot be reused.
          if (m.type !== 'user' || typeof m.uuid !== 'string' || typeof block.tool_use_id !== 'string'
            || !this.toolIds.has(block.tool_use_id) || this.resultIds.has(block.tool_use_id)) this.reject('control-reject-result-identity');

          this.resultIds.add(block.tool_use_id);

          if (this.phase === 'continued') {
            if (this.initialToolIds.has(block.tool_use_id)) this.reject('control-reject-late-result');

            if (!this.ackCall || block.tool_use_id !== this.ackCall || this.ackResult || !this.hostReceipt
              || this.hostResponse === undefined) this.reject('control-reject-result-order');

            if (block.is_error !== undefined && block.is_error !== false) this.reject('control-reject-result-error');

            // Anthropic tool_result content is either text or content blocks.
            // Accept only the exact successful host text, with no extra blocks.
            const content = block.content;
            const text = typeof content === 'string' ? content
              : z.tuple([z.object({ type: z.literal('text'), text: z.string() }).strict()]).safeParse(content);
            const response = typeof text === 'string' ? text : text.success ? text.data[0].text : undefined;

            if (response === undefined) this.reject('control-reject-response-shape');

            if (response !== this.hostResponse) this.reject('control-reject-response-content');

            this.ackResult = true;
            this.emit('control-native-ack-result');
          } else if (this.phase === 'terminal') this.reject('control-reject-late-result');
        }
      }
    }

    if (m.type !== 'result') return;

    if (!this.session || m.session_id !== this.session || typeof m.uuid !== 'string' || !m.uuid.trim()
      || typeof m.is_error !== 'boolean') this.reject('control-reject-terminal-shape');

    if (this.phase === 'acked') {
      // SDK has no dedicated cancelled result subtype. Preserve this limitation:
      // control acknowledgement + explicit terminal proves ordering, not rollback.
      if (m.subtype !== 'success' && m.subtype !== 'error_during_execution') this.reject('control-reject-terminal-kind');

      this.firstResult = m.uuid;
      this.phase = 'terminal';
      this.emit('terminal');

      return 'terminal';
    }

    if (this.phase !== 'continued') this.reject('control-reject-final');

    if (!this.hostReceipt) this.reject('control-reject-missing-host');

    if (!this.ackCall) this.reject('control-reject-missing-call');

    if (!this.ackResult) this.reject('control-reject-missing-result');

    if (m.uuid === this.firstResult || m.subtype !== 'success' || m.is_error !== false || m.result !== 'CONTROL_OK') this.reject('control-reject-final');

    this.phase = 'done';
    this.emit('qualified');

    return 'qualified';
  }
  continue(): SDKUserMessage {
    if (this.invalid || this.phase !== 'terminal' || !this.session) this.reject('control-reject-admission');

    this.phase = 'continued';
    this.emit('continued');

    return { type: 'user', session_id: this.session, parent_tool_use_id: null,
      message: { role: 'user', content: `Do not repeat hold_active. Call acknowledge_control with marker ${this.marker}, then reply exactly CONTROL_OK. No other tools.` } };
  }
}

export function controlTools(probe: ControlProbe) {
  const server = createSdkMcpServer({ name: 'control', tools: [] });
  const hold = toolDefinition({ name: 'hold_active', description: 'Harmless active-turn barrier; call once.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } })
    .server(args => probe.hold('initial', args));
  const ack = toolDefinition({ name: 'acknowledge_control', description: 'Acknowledge the new continuation marker.', inputSchema: { type: 'object', properties: { marker: { type: 'string' } }, required: ['marker'], additionalProperties: false } })
    .server(args => probe.acknowledge('continuation', args));
  const register = server.instance.registerTool.bind(server.instance) as unknown as
    (name: string, config: { description: string; inputSchema: z.ZodTypeAny }, callback: (args: unknown) => Promise<{ isError?: boolean; content: { type: 'text'; text: string }[] }>) => unknown;

  for (const [native, schema] of [[hold, z.object({}).strict()], [ack, ackSchema]] as const) {
    register(native.name, { description: native.description, inputSchema: schema }, async args => {
      probe.diagnostic('control-host-dispatch');

      try {
        const text = await native.execute!(args as never, {} as never);

        return { content: [{ type: 'text', text: String(text) }] };
      } catch {
        probe.diagnostic('control-host-tool-failed');

        return { isError: true, content: [{ type: 'text', text: 'rejected' }] };
      }
    });
  }

  return server;
}

/** One producer, one consumer; no queued follow-up until explicit terminal. */
export class ControlInput implements AsyncIterable<SDKUserMessage> {
  private wake?: (value: SDKUserMessage | undefined) => void;
  private nextMessage?: SDKUserMessage;
  private ended = false;
  send(message: SDKUserMessage) {
    if (this.ended || this.nextMessage) throw Error('Input rejected');

    if (this.wake) {
      const wake = this.wake;

      this.wake = undefined;
      wake(message);
    } else this.nextMessage = message;
  }
  end() { this.ended = true; this.wake?.(undefined); this.wake = undefined; }
  async *[Symbol.asyncIterator]() {
    while (!this.ended) {
      const message = this.nextMessage ?? await new Promise<SDKUserMessage | undefined>(resolve => { this.wake = resolve; });

      this.nextMessage = undefined;

      if (message) yield message;
    }
  }
}
