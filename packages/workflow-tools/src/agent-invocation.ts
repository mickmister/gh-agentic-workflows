import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { pin } from './contracts.ts';
import { AdmissionAuthority, digest, decodeRecord, encodeRecord, type Versioned } from './admission.ts';
import { RecoveryAuthority } from './recovery.ts';
import { agentInvocationInput, agentInvocationOutput } from './agent-invocation-contract.ts';
import { AgentResult, type ResultBinding, type SealedResult } from './agent-result.ts';

export type Resource = { pin: z.infer<typeof pin>; text: string };
export type Turn = { nativeId: string; text: string; prefix: string; result: z.infer<typeof agentInvocationOutput>['result']; validation?: 'not-requested' | 'valid' | 'invalid'; validation_error?: string };
export const bytesDigest = (text: string) => createHash('sha256').update(text).digest('hex');

/** Validate origin and future mutable lifecycle shapes without a record quota.
 * Receipt/completion stay immutable; non-origins acquire no session metadata. */
function encodeSessionLifecycle(value: Parameters<typeof encodeRecord>[0]) {
  encodeRecord(value);

  if (value.session) encodeRecord({ ...value, session: { ...value.session,
    bytes: Number.MAX_SAFE_INTEGER, active: 'f'.repeat(64), acquisition: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
  } });
}

export type AgentTurnHost = {
  harness: string;
  /** Preflight before any attempted mark. Unsupported harness/schema/policy must refuse here. */
  preflight?(input: { harness: string; schema?: Resource; policy?: Resource; deadline: number }): Promise<void>;
  /** Must resolve only the parent's admitted immutable resource closure. */
  resource(parent: Versioned, ref: string): Promise<Resource>;
  /** Resolves host-derived native path; validates full retained identity, settlement and prefix. */
  prior(origin: string, head: NonNullable<Versioned['value']['session']>): Promise<string>;
  run(input: { origin: string; prompt: Resource; schema?: Resource; policy?: Resource; model: string; payload?: string; harness?: string;
    submission: { binding: ResultBinding; read(): Promise<SealedResult | undefined>; write(record: SealedResult): Promise<unknown> };
    prior?: string; nativeId?: string; deadline: number; signal: AbortSignal; authorize(): Promise<void> }): Promise<Turn>;
};

/** One native-scheduled turn, not a scheduler. Uncertain attempted records and busy session
 * gaps remain fenced for reconciliation; they are NEVER released for automatic inference replay. */
export class AgentInvocationService {
  readonly authority: AdmissionAuthority;
  readonly recovery: RecoveryAuthority;
  readonly host: AgentTurnHost;
  constructor(authority: AdmissionAuthority, recovery: RecoveryAuthority, host: AgentTurnHost) {
    this.authority = authority; this.recovery = recovery; this.host = host;
  }
  async invoke(raw: unknown, binding: { actor: string; execution: string; owner: string; fence: number; signal: AbortSignal }) {
    const input = agentInvocationInput.parse(raw);

    if (input.execution_ref !== binding.execution) throw new Error('Foreign parent execution');

    const active = async () => {
      binding.signal.throwIfAborted();
      const current = await this.recovery.assertActive(binding.execution, binding.owner, binding.fence);

      decodeRecord(JSON.stringify(current.value));

      if (current.value.actor !== binding.actor) throw new Error('Foreign parent actor');

      return current;
    };

    const parent = await active();

    const resource = async (ref: string) => {
      const value = await this.host.resource(parent, ref);

      pin.parse(value.pin);

      if (value.pin.path !== ref || value.pin.repository !== parent.value.receipt.resolved.definition.repository || value.pin.commit !== parent.value.receipt.resolved.definition.commit) throw new Error('Foreign resource pin');

      if (value.text.includes('\0')) throw new Error('Invalid resource bytes');

      return value;
    };

    const prompt = await resource(input.prompt_ref);
    const schema = input.result_schema_ref ? await resource(input.result_schema_ref) : undefined;
    const policy = input.tool_policy_ref ? await resource(input.tool_policy_ref) : undefined;

    if (input.harness !== this.host.harness) throw new Error('Unsupported agent harness: ' + input.harness);

    await this.host.preflight?.({ harness: input.harness, schema, policy, deadline: parent.value.recovery!.deadline });
    const resources = [prompt, schema, policy].map(r => r ? { pin: r.pin, hash: bytesDigest(r.text) } : null);
    const key = digest([binding.execution, input.invocation_key, input.logical_generation]);
    const resolved = { ...parent.value.receipt.resolved, intent: { ...parent.value.receipt.resolved.intent,
      key, workflow: 'agent-invocation', input: { ...input, resources, parentContext: parent.value.recovery!.contextDigest } } };
    const admitted = await this.authority.admit(binding.actor, { id: 'candidate', workspace: resolved.intent.workspace, state: 'dispatching', resolved });
    let child = admitted.current;

    const reconcile = async (completed: Versioned) => {
      const evidence = completed.value.completion;

      if (!evidence) throw new Error('Missing retained completion evidence');

      if (evidence.origin === completed.value.receipt.id) {
        if (completed.value.actor !== binding.actor || evidence.head.parent !== binding.execution || evidence.head.head !== completed.value.receipt.id
          || completed.value.receipt.resolved.intent.input.execution_ref !== binding.execution
          || completed.value.receipt.resolved.intent.input.session_ref !== '') throw new Error('Completion binding mismatch');

        return;
      }

      const { origin, head, previousHead } = evidence;
      const request = completed.value.receipt.resolved.intent.input;

      if (request.execution_ref !== binding.execution || request.session_ref !== 'session:' + origin || head.parent !== binding.execution || head.head !== completed.value.receipt.id || completed.value.actor !== binding.actor) throw new Error('Completion binding mismatch');

      for (let attempt = 0; attempt < 8; attempt++) {
        await active(); // Mechanical release requires current authority; factual retention below does not.
        const retained = await this.authority.records.read(origin);
        const current = retained?.value.session;

        if (!retained || !current || retained.value.actor !== binding.actor || current.parent !== head.parent || current.nativeId !== head.nativeId || current.harness !== head.harness) throw new Error('Completion origin mismatch');

        // Prove advancement through immutable completion links, not just a different
        // active ID. Never consult the live native prefix for historical retrieval:
        // a later turn may currently be appending to it.
        if (current.head !== previousHead || current.active !== head.head) {
          let cursor = current.head;
          const seen = new Set<string>();

          while (cursor !== head.head) {
            if (seen.has(cursor)) throw new Error('Invalid session completion ancestry');

            seen.add(cursor);
            await active();
            const row = await this.authority.records.read(cursor);

            if (!row) throw new Error('Missing session completion ancestry');

            decodeRecord(JSON.stringify(row.value));
            const link = row.value.completion;

            if (row.value.actor !== binding.actor || row.value.receipt.state !== 'completed' || !link
              || link.origin !== origin || link.head.head !== cursor || link.head.parent !== head.parent
              || link.head.nativeId !== head.nativeId || link.head.harness !== head.harness || !link.previousHead
              || row.value.receipt.resolved.intent.input.execution_ref !== binding.execution
              || row.value.receipt.resolved.intent.input.session_ref !== 'session:' + origin) throw new Error('Conflicting active session child');

            if (cursor === current.head && digest(link.head) !== digest({ parent: current.parent, harness: current.harness, nativeId: current.nativeId, prefixDigest: current.prefixDigest, bytes: current.bytes, head: current.head })) throw new Error('Inconsistent retained session head');

            cursor = link.previousHead;
          }

          if (current.head === head.head && (current.prefixDigest !== head.prefixDigest || current.bytes !== head.bytes)) throw new Error('Inconsistent retained session head');

          if (current.active) {
            const owner = await this.authority.records.read(current.active);

            if (!owner) throw new Error('Conflicting active session child');

            decodeRecord(JSON.stringify(owner.value));
            const request = owner.value.receipt.resolved.intent.input;

            if (owner.value.actor !== binding.actor || request.execution_ref !== binding.execution || request.session_ref !== 'session:' + origin) throw new Error('Conflicting active session child');

            // A completed head reacquired by a stale caller is repaired below;
            // a legitimate later owner is never changed by historical retrieval.
            if (current.active !== head.head) return;

            if (!current.acquisition) throw new Error('Conflicting active session child');

            const { active: _active, acquisition: _acquisition, ...idle } = current;

            try { await this.authority.update(retained, { session: idle });

              return; }
            catch (error) { if (!(error instanceof Error) || !error.message.startsWith('Stale execution version')) throw error; }

            continue;
          } else return;
        }

        const prefix = await this.host.prior(origin, head); // Identity/settlement checked by trusted adapter.

        if (Buffer.byteLength(prefix) !== head.bytes || bytesDigest(prefix) !== head.prefixDigest) throw new Error('Corrupt completion prefix');

        try { await this.authority.update(retained, { session: head });

          return; }
        catch (error) { if (!(error instanceof Error) || !error.message.startsWith('Stale execution version')) throw error; }
      }

      throw new Error('Completion reconciliation contention');
    };

    const completedOutput = async (row: Versioned) => {
      await reconcile(row);

      return agentInvocationOutput.parse(row.value.receipt.result);
    };

    if (child.value.receipt.state === 'completed') {
      await reconcile(child);

      return agentInvocationOutput.parse(child.value.receipt.result);
    }

    if (child.value.phase !== 'known-unsent') throw new Error('Invocation uncertain; reconcile without replay');

    const id = child.value.receipt.id;
    // Reserve a conservative compact completion before any session acquisition or
    // attempted mark. Includes escaped validation diagnostics and all head fields.
    // Request bytes are measured by encodeRecord, not JS character counts.
    const reserveHead = { parent: binding.execution, harness: input.harness, nativeId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      prefixDigest: 'f'.repeat(64), bytes: Number.MAX_SAFE_INTEGER, head: id };

    encodeSessionLifecycle({ ...child.value, phase: 'acknowledged', receipt: { ...child.value.receipt, state: 'completed', result: {
      session_ref: 'session:' + (input.session_ref ? input.session_ref.slice(8) : id), text: '', result: null, output_status: 'overflow',
      output_evidence: { text_bytes: Number.MAX_SAFE_INTEGER, text_sha256: 'f'.repeat(64), result_bytes: Number.MAX_SAFE_INTEGER, result_sha256: 'f'.repeat(64) },
      validation: 'invalid', validation_error: '\u0001'.repeat(2000),
    } }, completion: { origin: input.session_ref ? input.session_ref.slice(8) : id, previousHead: 'f'.repeat(64), head: reserveHead }, ...(!input.session_ref ? { session: reserveHead } : {}) });
    let origin = id, session: Versioned | undefined, prior: string | undefined;

    if (input.session_ref) {
      origin = input.session_ref.slice('session:'.length);
      session = await this.authority.records.read(origin) ?? undefined;

      if (!session) throw new Error('Missing session origin');

      decodeRecord(JSON.stringify(session.value));
      const head = session.value.session;

      if (!head || head.parent !== binding.execution || session.value.actor !== binding.actor || head.harness !== input.harness || head.active && head.active !== id) throw new Error('Foreign or busy session');

      // Completion is persisted BEFORE releasing a head. A gap never becomes reusable.
      const latest = await this.authority.records.read(head.head);

      if (!latest || latest.value.receipt.state !== 'completed') throw new Error('Unsettled session head');

      prior = await this.host.prior(origin, head);

      if (Buffer.byteLength(prior) !== head.bytes || bytesDigest(prior) !== head.prefixDigest) throw new Error('Corrupt session prefix');

      // Revalidate AFTER origin/prefix reads as well as AFTER acquiring it. A
      // pre-acquisition reread alone cannot close the two-record race.
      const beforeAcquire = await this.authority.records.read(id);

      if (!beforeAcquire || beforeAcquire.value.digest !== child.value.digest) throw new Error('Invocation identity changed');

      if (beforeAcquire.value.receipt.state === 'completed') return completedOutput(beforeAcquire);

      if (beforeAcquire.value.phase !== 'known-unsent') throw new Error('Invocation uncertain; reconcile without replay');

      child = beforeAcquire;

      if (!head.active) {
        const acquisition = randomUUID();

        try { session = await this.authority.update(session, { session: { ...head, active: id, acquisition } }); }
        catch (error) {
          const retained = await this.authority.records.read(origin);

          if (retained?.value.session?.active !== id || retained.value.session.acquisition !== acquisition) {
            const winner = await this.authority.records.read(id);

            if (winner?.value.receipt.state === 'completed') return completedOutput(winner);

            throw error;
          }

          session = retained; // Exact acquisition landed; response was lost.
        }
      }

      const acquired = await this.authority.records.read(id);

      if (!acquired || acquired.value.digest !== child.value.digest) throw new Error('Invocation identity changed');

      if (acquired.value.receipt.state === 'completed') return completedOutput(acquired);

      if (acquired.value.phase !== 'known-unsent') throw new Error('Invocation uncertain; reconcile without replay');

      child = acquired;
    }

    await active();

    try {
      child = await this.authority.update(child, { phase: 'attempted', receipt: { ...child.value.receipt, state: 'running' } });
    } catch (error) {
      const winner = await this.authority.records.read(id);

      if (winner?.value.receipt.state === 'completed' && winner.value.digest === child.value.digest) return completedOutput(winner);

      // Attempted winner (including a lost attempted-write response) is uncertain.
      // Never clear ownership or enter the harness on its behalf.
      throw error;
    }

    // Factual bounded origin link while this recovery owner is active, BEFORE
    // native effects. No replay permission, business input or pin is changed.
    const linkedParent = await active();
    const attempts = linkedParent.value.nativeAttempts ?? { origins: [], runs: [] };

    if (!attempts.origins.includes(origin)) await this.authority.update(linkedParent, {
      nativeAttempts: { ...attempts, origins: [...attempts.origins, origin] },
    });

    await active();
    const resultBinding: ResultBinding = { invocation: id, session: origin, occurrence: parent.value.recovery!.occurrence,
      contextDigest: digest({ actor: binding.actor, parent: binding.execution, admission: child.value.digest }),
      schemaDigest: digest(schema ? { pin: schema.pin, text: schema.text } : { type: 'object', additionalProperties: true }) };
    const submission = {
      binding: resultBinding,
      read: async () => {
        const row = await this.authority.records.read(id);

        if (!row || row.value.actor !== binding.actor || row.value.digest !== child.value.digest) throw new Error('Result admission identity mismatch');

        return row.value.sealedResult;
      },
      write: async (record: SealedResult) => {
        await active();
        const row = await this.authority.records.read(id);

        if (!row || row.value.actor !== binding.actor || row.value.digest !== child.value.digest
          || row.value.phase !== 'attempted' || row.value.receipt.state !== 'running') throw new Error('Result invocation is not active');

        if (digest(record.binding) !== digest(resultBinding)) throw new Error('Result binding conflict');

        if (row.value.sealedResult) {
          if (digest(row.value.sealedResult) !== digest(record)) throw new Error('Result already sealed with different intent');

          return;
        }

        child = await this.authority.update(row, { sealedResult: record as NonNullable<Versioned['value']['sealedResult']> });
      },
    };
    const turn = await this.host.run({ origin, prompt, schema, policy, submission, model: input.model, payload: input.payload, harness: input.harness, prior,
      nativeId: session?.value.session?.nativeId, deadline: parent.value.recovery!.deadline, signal: binding.signal,
      authorize: async () => {
        await active();
        const current = await this.authority.records.read(id);

        if (!current || current.value.phase !== 'attempted' || current.value.receipt.state !== 'running') throw new Error('Invocation is not active');

        if (session) {
          const retained = await this.authority.records.read(origin);

          if (retained?.value.session?.active !== id) throw new Error('Session turn lost ownership');
        }
      },
    });

    // Trusted normal settlement is a fact, even after disconnect/deadline/fence loss.
    // CAS child identity still fences competing writers; no further effect is authorized here.
    if (session) {
      const retained = await this.authority.records.read(origin);

      if (retained?.value.session?.active !== id || retained.value.session.head !== session.value.session!.head) throw new Error('Completion lost session ownership');
    }

    // The authority-backed seal is primary. Native prose and adapter-returned JSON
    // cannot replace it; an absent seal is incomplete, never replay permission.
    const retainedResult = await new AgentResult(resultBinding, submission, () => {}, binding.signal).read();

    turn.result = retainedResult?.payload as Turn['result'] ?? null;
    turn.validation = retainedResult ? (schema ? 'valid' : 'not-requested') : 'invalid';
    turn.validation_error = retainedResult ? '' : 'Result pending: agent_result_submit receipt required';
    const textBytes = Buffer.byteLength(turn.text), resultText = JSON.stringify(turn.result);
    const outputEvidence = { text_bytes: textBytes, text_sha256: bytesDigest(turn.text),
      result_bytes: Buffer.byteLength(resultText), result_sha256: bytesDigest(resultText) };
    const output = { session_ref: 'session:' + origin, text: turn.text, result: turn.result,
      result_receipt: retainedResult?.receipt ?? null,
      validation: turn.validation ?? 'not-requested', validation_error: turn.validation_error ?? '' };
    let result: z.infer<typeof agentInvocationOutput>;
    const overflow = () => agentInvocationOutput.parse({ ...output, text: '', output_status: 'overflow', output_evidence: outputEvidence });

    // UTF-8 byte limit, not just schema character limit. Oversized known text is
    // retained as overflow evidence, never silently truncated or called uncertain.
    result = textBytes > 128000 ? overflow() : agentInvocationOutput.parse(output);
    const head = { parent: binding.execution, harness: input.harness, nativeId: turn.nativeId,
      prefixDigest: bytesDigest(turn.prefix), bytes: Buffer.byteLength(turn.prefix), head: id };
    // Persist primary completion first. Failure after this point leaves busy metadata, not replay eligibility.
    const completion = { origin, head, ...(session ? { previousHead: session.value.session!.head } : {}) };
    const candidate = () => ({ ...child.value, phase: 'acknowledged' as const, receipt: { ...child.value.receipt, state: 'completed' as const, result },
      completion, ...(!session ? { session: head } : {}) });

    encodeSessionLifecycle(candidate());

    for (let attempt = 0; ; attempt++) {
      try {
        child = await this.authority.update(child, { phase: 'acknowledged', receipt: { ...child.value.receipt, state: 'completed', result },
          completion, ...(!session ? { session: head } : {}) });
        break;
      } catch (error) {
        const retained = await this.authority.records.read(id);

        if (!retained || retained.value.digest !== child.value.digest || retained.value.actor !== binding.actor) throw error;

        if (retained.value.receipt.state === 'completed') {
          if (digest(retained.value.completion) !== digest(completion) || digest(retained.value.receipt.result) !== digest(result)) throw new Error('Conflicting factual completion');

          child = retained; break; // Completion landed but response was lost.
        }

        if (attempt >= 7 || retained.version === child.version || retained.value.phase !== 'attempted' || retained.value.receipt.state !== 'running') throw error;

        child = retained; // Mechanical CAS retry only; no inference or authority renewal.
      }
    }

    // If authority disappeared, leave retained factual completion for a current owner to reconcile.
    try { await active(); } catch { return result; }

    await reconcile(child);

    return result;
  }
}
