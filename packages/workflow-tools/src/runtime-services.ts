import { z } from 'zod';
import { AdmissionAuthority, decodeRecord, digest, type Versioned } from './admission.ts';
import { descriptor, intent, receipt, resolved, type Intent } from './contracts.ts';
import { CapabilityError, type Invocation } from './definitions.ts';

type Receipt = z.infer<typeof receipt>;
type Resolved = z.infer<typeof resolved>;
export type Observation = Pick<Receipt, 'state' | 'provider' | 'checkpoint' | 'result'>;
/** Implementations are trusted host configuration, never selected by payload. */
export interface LifecycleProvider {
  launch(record: Versioned['value']): Promise<void>;
  observe(record: Versioned['value'], signal: AbortSignal): Promise<Observation>;
  cancel(record: Versioned['value']): Promise<void>;
  /** Read-only. retry-safe means proof that no cancellation effect was sent. */
  cancellation(record: Versioned['value'], signal: AbortSignal): Promise<'confirmed' | 'retry-safe' | 'uncertain'>;
}
export type ImmutableResponse = { locator: string; revision: string; digest: string };
export type RepairAuthorization = { invocation: string; resultIdentity: string; retainedState: string; provenance: string };
/** A-owned authorization seam. Validation is not a human decision, nor permission to replay. */
export interface ContinuationAdapter {
  validateResponse(record: Versioned['value'], locator: string, context: Invocation): Promise<ImmutableResponse>;
  prepareRepair(record: Versioned['value'], response: ImmutableResponse, context: Invocation): Promise<RepairAuthorization>;
  continueAuthorized(record: Versioned['value'], response: ImmutableResponse, authorization: RepairAuthorization, context: Invocation): Promise<Receipt>;
}
export interface LifecycleBinding {
  authority: AdmissionAuthority;
  authorize(actor: string, workspace: string, tool: string): Promise<void>;
  catalog(workspace: string): Promise<z.infer<typeof descriptor>[]>;
  resolve(input: Intent): Promise<Resolved>;
  provider: LifecycleProvider;
  continuation?: ContinuationAdapter;
}
const terminal = (value: Receipt) => ['completed', 'failed', 'canceled'].includes(value.state);

/** One lifecycle implementation for every public transport. All effects require shared CAS. */
export function createRuntimeServices(binding: LifecycleBinding): Invocation['services'] {
  const { authority, provider } = binding;
  async function selected(input: Record<string, unknown>, context: Invocation, tool = 'workflow_status'): Promise<Versioned> {
    const row = await authority.records.read(String(input.id));
    if (!row) throw new CapabilityError('Unknown workflow handle');
    decodeRecord(JSON.stringify(row.value));
    if (row.value.receipt.id !== input.id || row.value.actor !== context.actor) throw new CapabilityError('Workflow handle is not authorized');
    await binding.authorize(context.actor, row.value.receipt.workspace, tool);
    return row;
  }
  async function workspace(context: Invocation, value: string, tool: string) {
    if (!context.actor) throw new CapabilityError('Unbound actor');
    await binding.authorize(context.actor, value, tool);
  }
  async function resolve(input: Record<string, unknown>, context: Invocation, tool = 'workflow_run') {
    const value = intent.parse(input);
    await workspace(context, value.workspace, tool);
    const pinned = resolved.parse(await binding.resolve(value));
    if (digest(pinned.intent) !== digest(value)) throw new Error('Resolver changed intent');
    return pinned;
  }
  async function observe(row: Versioned, context: Invocation): Promise<Receipt> {
    if (row.value.phase === 'known-unsent') return row.value.receipt;
    // Observation is never a dispatch and never grants methodology approval.
    const update = await provider.observe(row.value, context.signal);
    context.signal.throwIfAborted();
    return receipt.parse({ ...row.value.receipt, ...update });
  }
  const services: Invocation['services'] = {
    async workflow_list(input, context) {
      const value = String(input.workspace);
      await workspace(context, value, 'workflow_list');
      return { workflows: await binding.catalog(value) };
    },
    async workflow_describe(input, context) {
      const list = await services.workflow_list(input, context) as { workflows: z.infer<typeof descriptor>[] };
      const found = list.workflows.find(item => item.id === input.workflow);
      if (!found) throw new CapabilityError('Workflow is not configured');
      return found;
    },
    async workflow_validate(input, context) { return { valid: true, resolved: await resolve(input, context, 'workflow_validate') }; },
    async workflow_run(input, context) {
      const pinned = await resolve(input, context);
      let { current } = await authority.admit(context.actor, receipt.parse({ id: 'pending', workspace: pinned.intent.workspace, state: 'dispatching', resolved: pinned }));
      if (current.value.phase !== 'known-unsent' || current.value.cancellationRequested) return observe(current, context);
      // CAS winner alone may POST. A crash after this write is uncertain, never unsent.
      context.signal.throwIfAborted();
      try { current = await authority.update(current, { phase: 'attempted' }); }
      catch (error) {
        if (!(error instanceof Error) || error.message !== 'Stale execution version; reload without replay') throw error;
        return observe(await selected({ id: current.value.receipt.id }, context), context);
      }
      try { await provider.launch(current.value); }
      catch { return { ...current.value.receipt, state: 'uncertain' }; }
      // Cancellation racing the effect must not erase its acknowledgement.
      for (;;) {
        const latest = await selected({ id: current.value.receipt.id }, context);
        if (latest.value.phase === 'acknowledged') return latest.value.receipt;
        try { return (await authority.update(latest, { phase: 'acknowledged', receipt: { ...latest.value.receipt, state: 'queued' } })).value.receipt; }
        catch (error) { if (!(error instanceof Error) || error.message !== 'Stale execution version; reload without replay') throw error; }
      }
    },
    async workflow_status(input, context) { return observe(await selected(input, context), context); },
    async workflow_evidence(input, context) {
      const value = await observe(await selected(input, context, 'workflow_evidence'), context);
      return { id: value.id, evidence: { state: value.state, runtime: value.resolved.runtime, definition: value.resolved.definition,
        sources: value.resolved.sources, provider: value.provider ?? null, observation: value.result ?? null,
        methodologyAcceptance: null }, rawAccess: 'authorized-host-only' };
    },
    async workflow_cancel(input, context) {
      let row = await selected(input, context, 'workflow_cancel');
      // Sticky intent first, separate from attempted/confirmed delivery.
      if (!row.value.cancellationRequested) row = await authority.update(row, { cancellationRequested: true });
      if (row.value.phase === 'known-unsent') {
        return (await authority.update(row, { receipt: { ...row.value.receipt, state: 'canceled' }, cancellationDelivery: 'confirmed' })).value.receipt;
      }
      if (row.value.cancellationDelivery === 'confirmed') return observe(row, context);
      if (row.value.cancellationDelivery === 'attempted') {
        const delivery = await provider.cancellation(row.value, context.signal);
        if (delivery === 'uncertain') return observe(row, context);
        if (delivery === 'confirmed') {
          row = await authority.update(row, { cancellationDelivery: 'confirmed' });
          return observe(row, context);
        }
        // Only trusted proof of no effect permits another delivery attempt.
      }
      row = await authority.update(row, { cancellationDelivery: 'attempted' });
      try { await provider.cancel(row.value); }
      catch { return observe(row, context); }
      // A delivered POST is not provider cancellation confirmation.
      const delivery = await provider.cancellation(row.value, context.signal);
      if (delivery === 'confirmed') row = await authority.update(row, { cancellationDelivery: 'confirmed' });
      return observe(row, context);
    },
    async workflow_wait(input, context) {
      const row = await selected(input, context, 'workflow_wait');
      let value = row.value.receipt;
      const deadline = Date.now() + Number(input.timeoutSeconds) * 1000;
      while (!terminal(value)) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) return { outcome: 'timeout', receipt: value };
        const timeout = new Error('Observation deadline');
        const controller = new AbortController();
        const signal = AbortSignal.any([context.signal, controller.signal]);
        const timer = setTimeout(() => controller.abort(timeout), remaining);
        let abort: (() => void) | undefined;
        try {
          value = await Promise.race([observe(await selected(input, context), { ...context, signal }), new Promise<never>((_, reject) => {
            abort = () => reject(signal.reason); signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort();
          })]);
        } catch (error) { if (error === timeout) return { outcome: 'timeout', receipt: value }; throw error; }
        finally { clearTimeout(timer); if (abort) signal.removeEventListener('abort', abort); }
        if (!terminal(value)) await new Promise(ok => setTimeout(ok, Math.max(0, Math.min(250, deadline - Date.now()))));
      }
      return { outcome: 'settled', receipt: value };
    },
    async workflow_continue(input, context) {
      const row = await selected(input, context, 'workflow_continue'), adapter = binding.continuation;
      if (!adapter) throw new CapabilityError('Continuation/prepareRepair production binding is unavailable');
      const response = await adapter.validateResponse(row.value, String(input.response), context);
      if (!response.locator || !response.revision || !/^[a-f0-9]{64}$/.test(response.digest)) throw new Error('Invalid immutable response witness');
      const authorization = await adapter.prepareRepair(row.value, response, context);
      if (!authorization.invocation || !authorization.resultIdentity || !authorization.retainedState || !authorization.provenance) throw new Error('Missing repair authorization witness');
      const result = receipt.parse(await adapter.continueAuthorized(row.value, response, authorization, context));
      if (result.id !== row.value.receipt.id || digest(result.resolved) !== row.value.digest) throw new Error('Continuation changed retained identity');
      return result;
    },
  };
  return services;
}
