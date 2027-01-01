import { nativeAbortBoundary, type NativeAbortClient, type NativeBoundaryLabel } from './opencode-native-boundary.js';

export type CausalLabel = NativeBoundaryLabel | 'causal-connected' | 'causal-active' | 'causal-terminal'
  | 'causal-rejected' | 'causal-measured' | 'causal-cleanup-completed' | 'causal-cleanup-failed' | 'causal-setup-failed';

/** One session and one caller-selected native user message. No scheduling or continuation. */
export class CausalObservation {
  private invalid = false;
  private assistant?: string;
  private call?: string;
  private host = false;
  private toolState?: 'pending' | 'running' | 'completed' | 'error';
  private part?: string;
  private activeEmitted = false;
  private abortStarted = false;
  private terminal = false;
  private ack = false;
  private resolveActive!: () => void;
  readonly active = new Promise<void>(resolve => { this.resolveActive = resolve; });
  private resolveDone!: (value: boolean) => void;
  readonly done = new Promise<boolean>(resolve => { this.resolveDone = resolve; });
  private readonly boundary;

  constructor(client: NativeAbortClient, private readonly session: string, private readonly userMessage: string,
    private readonly marker: string, private readonly emit: (label: CausalLabel) => void) {
    if (![session, userMessage, marker].every(value => typeof value === 'string' && Boolean(value.trim()))) {
      throw Error('Nonempty native identities required');
    }

    this.boundary = nativeAbortBoundary(client, session, label => {
      emit(label);

      if (label === 'native-abort-true') this.ack = true;
      else if (!['native-abort-request', 'native-idle', 'native-observer-closed'].includes(label)) this.reject();
    });
  }
  private reject() {
    if (!this.invalid) {
      this.invalid = true;
      this.emit('causal-rejected');
      this.resolveDone(false);
    }
  }
  private ready() {
    if (!this.invalid && this.host && this.toolState === 'running' && this.assistant && !this.abortStarted && !this.activeEmitted) {
      this.activeEmitted = true;
      this.emit('causal-active');
      this.resolveActive();
    }
  }
  hostBarrier(args: unknown) {
    if (this.host || !args || typeof args !== 'object' || Array.isArray(args)
      || Object.keys(args).length !== 1 || (args as { marker?: unknown }).marker !== this.marker) {
      this.reject();

      throw Error('Rejected barrier');
    }

    this.host = true;
    this.ready();
  }
  event(event: unknown) {
    // Boundary checks common envelopes before any causal-specific interpretation.
    this.boundary.event(event);

    if (this.invalid) return;

    const value = event as { type: string; properties: Record<string, any> };
    const p = value.properties;

    if (p.sessionID !== undefined && p.sessionID !== this.session) return this.reject();

    if (value.type === 'message.updated') {
      const info = p.info;

      if (!info || info.sessionID !== this.session || typeof info.id !== 'string' || !info.id.trim()) return this.reject();

      if (info.role === 'assistant') {
        if (info.id === this.userMessage || info.parentID !== this.userMessage
          || (this.assistant && this.assistant !== info.id) || this.terminal) return this.reject();

        // Failure without a terminal timestamp is still failure evidence, never
        // fresh active work that a later abort can claim to have interrupted.
        if (info.error !== undefined && (info.time?.completed === undefined || !this.ack)) return this.reject();

        this.assistant = info.id;

        if (info.time?.completed !== undefined) {
          // Require an explicit aborted assistant terminal AFTER the abort response.
          if (!this.ack || !this.abortStarted || !Number.isFinite(info.time.completed)
            || info.error?.name !== 'MessageAbortedError' || !this.call) return this.reject();

          this.terminal = true;
          this.emit('causal-terminal');
        }
      } else if (info.role !== 'user' || info.id !== this.userMessage) return this.reject();
    } else if (value.type === 'message.part.updated') {
      const part = p.part;

      if (!part || part.sessionID !== this.session || typeof part.id !== 'string' || !part.id.trim()
        || typeof part.messageID !== 'string' || !part.messageID.trim()) return this.reject();

      // A bound identity cannot escape provenance checks by changing variant.
      if (part.id === this.part && (part.type !== 'tool' || part.messageID !== this.assistant
        || part.callID !== this.call || part.tool !== 'tanstack_hold_active')) return this.reject();

      if (part.type === 'tool') {
        if (!this.assistant || part.messageID !== this.assistant || part.tool !== 'tanstack_hold_active'
          || typeof part.callID !== 'string' || !part.callID.trim() || (this.call && this.call !== part.callID)
          || typeof part.id !== 'string' || !part.id.trim() || (this.part && this.part !== part.id)) return this.reject();

        this.call = part.callID;
        this.part = part.id;
        const next = part.state?.status;

        if (!['pending', 'running', 'completed', 'error'].includes(next)
          || this.terminal || this.toolState === 'completed' || this.toolState === 'error'
          || (this.toolState === 'running' && next === 'pending')) return this.reject();

        // Terminal work cannot authorize an abort, even if host delivery lagged.
        if ((next === 'completed' || next === 'error') && !this.abortStarted) return this.reject();

        if (part.state?.status === 'running') {
          const input = part.state.input;

          if (!input || typeof input !== 'object' || Array.isArray(input)
            || Object.keys(input).length !== 1 || input.marker !== this.marker || this.abortStarted) return this.reject();
        }

        this.toolState = next;
      }
    } else if (value.type === 'message.removed' || value.type === 'message.part.removed') {
      // This dedicated stream belongs to one turn. Removal destroys the
      // evidence chain; never retain a stale running/terminal snapshot.
      return this.reject();
    } else if (value.type === 'session.status') {
      const status = p.status;

      if (p.sessionID !== this.session || !status || typeof status !== 'object' || Array.isArray(status)
        || !['idle', 'busy', 'retry'].includes(status.type)) return this.reject();

      if (status.type === 'retry' && (!Number.isInteger(status.attempt) || status.attempt < 0
        || typeof status.message !== 'string' || !Number.isFinite(status.next))) return this.reject();

      // Initial status is not active evidence. Once work is observed, idle or
      // retry contradicts the held active chain; after terminal, busy/retry
      // contradicts cessation. Status idle NEVER satisfies native idle evidence.
      if (this.terminal) {
        if (status.type !== 'idle') return this.reject();
      } else if ((this.host || this.toolState === 'running' || this.abortStarted) && status.type !== 'busy') {
        return this.reject();
      }
    } else if (value.type === 'session.error' || value.type === 'server.instance.disposed') {
      return this.reject();
    } else if (value.type === 'session.idle') {
      if (!this.terminal || !this.boundary.observed()) return this.reject();

      this.emit('causal-measured');
      this.resolveDone(true);
    }

    this.ready();
  }
  async abort() {
    if (this.invalid || !this.host || this.toolState !== 'running' || !this.assistant || !this.part || this.terminal || this.abortStarted) throw Error('Active barrier required');

    this.abortStarted = true;
    await this.boundary.abort();
  }
  measured() { return !this.invalid && this.terminal && this.boundary.observed(); }
  lost() { this.boundary.lost(); this.reject(); }
  close() { this.boundary.close(); }
}
