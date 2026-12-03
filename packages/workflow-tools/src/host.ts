import { z } from 'zod';
import { intent, receipt, resolved, resolvePolicies } from './contracts.ts';
import { CapabilityError, type ContextFactory, type Invocation } from './definitions.ts';
import { AdmissionAuthority, digest, type ConditionalRecords, type Versioned } from './admission.ts';
import { loadDeployment, type DeploymentRead } from './deployment.ts';

export type Deployment = Awaited<ReturnType<typeof loadDeployment>>;
export type Receipt = z.infer<typeof receipt>;
/** A host-owned provider binding, never a model-selectable backend or executable path. */
export interface ExecutionBinding {
  validate(value: z.infer<typeof resolved>): Promise<void>;
  launch(value: Receipt): Promise<void>;
  observe(value: Receipt, signal: AbortSignal): Promise<Receipt>;
  cancel(value: Receipt): Promise<void>;
}
const settled = (value: Receipt) => ['completed', 'failed', 'canceled'].includes(value.state);

/** Authenticate outside this factory on every connection. authorize must check current grants,
 * including revocation, on EVERY invocation. Handle authorization is additionally checked here.
 * No Node module is imported by the portable adapters.
 */
export function createHostContextFactory(options: {
  actor: string; workspace: string; deployment: Deployment; records: ConditionalRecords;
  execution: ExecutionBinding; authorize: Invocation['authorize'];
}): ContextFactory {
  const authority = new AdmissionAuthority(options.records);
  // Snapshot host authority, including deployment resource closure. Caller mutation grants nothing.
  const deployment = structuredClone(options.deployment);
  const actor = options.actor, workspace = options.workspace;
  if (!actor || actor.length > 200) throw new CapabilityError('Authenticated actor required');
  async function read(id: unknown) {
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw new CapabilityError('Execution denied');
    const current = await options.records.read(id);
    if (!current || current.value.actor !== actor || current.value.receipt.workspace !== workspace) throw new CapabilityError('Execution denied');
    return current;
  }
  function selected(id: unknown) {
    const workflow = deployment.workflows.find(item => item.descriptor.id === id);
    if (!workflow) throw new CapabilityError('Workflow not configured');
    return workflow;
  }
  async function normalize(raw: Record<string, unknown>) {
    const request = intent.parse(raw);
    if (request.workspace !== workspace) throw new CapabilityError('Workspace denied');
    const workflow = selected(request.workflow);
    const value = resolved.parse({ intent: request, runtime: deployment.provenance.runtime,
      definition: workflow.descriptor.definition, sources: [...deployment.provenance.sources].sort((a,b)=>a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : 0), policies: resolvePolicies({}) });
    await options.execution.validate(value);
    return value;
  }
  function same(before: Receipt, raw: Receipt) {
    const next = receipt.parse(raw);
    if (next.id !== before.id || next.workspace !== before.workspace || digest(next.resolved) !== digest(before.resolved)) throw new Error('Provider receipt identity mismatch');
    if (before.provider && digest(before.provider) !== digest(next.provider ?? null)) throw new Error('Provider receipt identity mismatch');
    return next;
  }
  async function observe(current: Versioned, context: Invocation) {
    context.signal.throwIfAborted();
    const observed = same(current.value.receipt, await options.execution.observe(current.value.receipt, context.signal));
    context.signal.throwIfAborted();
    return authority.update(current, { receipt: observed });
  }
  const services: Invocation['services'] = {
    async workflow_list() { return { workflows: deployment.workflows.map(item => item.descriptor) }; },
    async workflow_describe(raw) { return selected(raw.workflow).descriptor; },
    async workflow_validate(raw) { return { valid: true, resolved: await normalize(raw) }; },
    async workflow_run(raw, context) {
      const value = await normalize(raw);
      context.signal.throwIfAborted();
      const admission = await authority.admit(actor, { id: 'pending', workspace, state: 'dispatching', resolved: value });
      if (!admission.created) return admission.current.value.receipt;
      // The create winner alone may cross this fence. A crash here deliberately sacrifices
      // liveness. Fresh instances NEVER claim known-unsent/attempted records or redispatch.
      const attempted = await authority.update(admission.current, { phase: 'attempted',
        receipt: { ...admission.current.value.receipt, state: 'uncertain' } });
      // Observation cancellation cannot cancel an admitted effect. No invocation signal passed.
      try { await options.execution.launch(attempted.value.receipt); }
      catch { return attempted.value.receipt; }
      return (await authority.update(attempted, { phase: 'acknowledged',
        receipt: { ...attempted.value.receipt, state: 'queued' } })).value.receipt;
    },
    async workflow_status(raw, context) { return (await observe(await read(raw.id), context)).value.receipt; },
    async workflow_evidence(raw, context) {
      const current = await observe(await read(raw.id), context);
      return { id: current.value.receipt.id, evidence: { phase: current.value.phase,
        cancellationRequested: current.value.cancellationRequested, methodologyAcceptance: null,
        providerEvidence: current.value.receipt.result ?? {} }, rawAccess: 'authorized-host-only' };
    },
    async workflow_cancel(raw) {
      let current = await read(raw.id);
      if (current.value.cancellationRequested) return current.value.receipt;
      current = await authority.update(current, { cancellationRequested: true });
      // No cancellation confirmation inferred from a successful request.
      await options.execution.cancel(current.value.receipt);
      return current.value.receipt;
    },
    async workflow_wait(raw, context) {
      const deadline = Date.now() + Number(raw.timeoutSeconds) * 1000;
      let current = await read(raw.id);
      while (!settled(current.value.receipt) && Date.now() < deadline) {
        const timeout = new AbortController();
        const timer = setTimeout(() => timeout.abort(), Math.max(1, deadline - Date.now()));
        const signal = AbortSignal.any([context.signal, timeout.signal]);
        let onAbort: (() => void) | undefined;
        try {
          // Race also bounds a provider that ignores abort; observe checks before persistence.
          const pending = observe(current, { ...context, signal });
          current = await Promise.race([pending, new Promise<never>((_, reject) => {
            onAbort = () => reject(signal.reason);
            signal.addEventListener('abort', onAbort, { once: true });
            if (signal.aborted) onAbort();
          })]);
        } catch (error) {
          if (context.signal.aborted) throw error;
          if (!timeout.signal.aborted) throw error;
          break;
        } finally { clearTimeout(timer); if (onAbort) signal.removeEventListener('abort', onAbort); }
        if (!settled(current.value.receipt)) await new Promise(ok => setTimeout(ok, Math.min(100, Math.max(0, deadline - Date.now()))));
      }
      return { outcome: settled(current.value.receipt) ? 'settled' : 'timeout', receipt: current.value.receipt };
    },
  };
  return async (callId, signal) => ({ actor, callId, signal, services,
    async authorize(tool, input) {
      if (input.workspace !== undefined && input.workspace !== workspace) throw new CapabilityError('Workspace denied');
      await options.authorize(tool, input);
      if (input.id !== undefined) await read(input.id);
    } });
}

/** Bound pinned loader entry for trusted CLI/MCP/RPC installations. Source vectors come
 * from the trusted frozen source resolver, never from workflow_run arguments.
 */
export async function createConfiguredHostContextFactory(options: Omit<Parameters<typeof createHostContextFactory>[0], 'deployment'> & {
  deploymentConfig: Parameters<typeof loadDeployment>[0]; readDeployment: DeploymentRead;
}) {
  const deployment = await loadDeployment(options.deploymentConfig, options.readDeployment);
  return createHostContextFactory({ ...options, deployment });
}
