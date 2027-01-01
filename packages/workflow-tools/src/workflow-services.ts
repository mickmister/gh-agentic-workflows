// Canonical service composition. The host supplies verified identity, policy,
// exact resolution and transport; tool arguments never supply authority.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AdmissionAuthority, digest, type Versioned } from './admission.ts';
import { intent, resolved, descriptor, receipt, type Intent } from './contracts.ts';
import { CapabilityError, type Invocation } from './definitions.ts';

type GitHubPrincipal = { userId: string; installationId: number;
  repository: string; role: 'write' | 'maintain' | 'admin';
  actions: 'write'; workspace: string; policyDigest?: string; sourceEffects: readonly string[];
};
export type Principal = { kind: 'local-host'; hostId: string; repository: string; workspace: string;
  policyDigest: string; sourceEffects: readonly string[]; userId?: never; installationId?: never; role?: never; actions?: never }
  | ({ kind: 'github-app-user' } & GitHubPrincipal) | ({ kind: 'github-pat-user' } & GitHubPrincipal);
export type WorkflowHost = {
  // Verify /user, configured scope and repository role with a user token.
  // App users also require installation grants; PAT users require direct
  // repository access. GitHub enforces token scopes on the actual effect.
  principal(): Promise<Principal>;
  catalog(principal: Principal): Promise<z.infer<typeof descriptor>[]>;
  resolve(input: Intent, principal: Principal): Promise<z.infer<typeof resolved>>;
  dispatch(current: Versioned, principal: Principal): Promise<void>;
  evidence(current: Versioned, principal: Principal): Promise<z.infer<typeof import('./contracts.ts').jsonObject>>;
};

export function workflowServices(authority: AdmissionAuthority, host: WorkflowHost) {
  async function principal(context: Invocation, workspace?: string) {
    const value = await host.principal();

    if (value.kind === 'local-host') {
      if (!z.string().uuid().safeParse(value.hostId).success || !/^[a-f0-9]{64}$/.test(value.policyDigest)
        || context.actor !== `local:${value.hostId}` || workspace !== undefined && workspace !== value.workspace)
        throw new CapabilityError('Trusted local host and workspace required');

      return value;
    }

    if (!['github-app-user', 'github-pat-user'].includes(value.kind) || !/^\d+$/.test(value.userId) || !Number.isSafeInteger(value.installationId)
      || value.installationId <= 0 || !['write', 'maintain', 'admin'].includes(value.role) || value.actions !== 'write'
      || context.actor !== `github:${value.userId}` || workspace !== undefined && workspace !== value.workspace)
      throw new CapabilityError('Verified GitHub user, configured scope, role and workspace required');

    return value;
  }

  async function owned(input: Record<string, unknown>, context: Invocation) {
    const p = await principal(context), current = await authority.records.read(String(input.id));

    if (!current || current.value.actor !== context.actor || current.value.receipt.workspace !== p.workspace
      || current.value.launch?.installationId !== p.installationId || current.value.launch?.policyDigest !== p.policyDigest)
      throw new CapabilityError('Execution is outside actor/workspace scope');

    return { p, current };
  }

  async function resolve(input: Intent, p: Principal) {
    const value = resolved.parse(await host.resolve(input, p));

    if (digest(value.intent) !== digest(input)) throw new CapabilityError('Resolver changed authored intent');

    if (value.runtime.repository !== p.repository) throw new CapabilityError('Runtime repository outside verified grant');

    if (value.sources.some(source => !p.sourceEffects.includes(source.repo))) throw new CapabilityError('Source scope not granted');

    return value;
  }

  return {
    workflow_list: async (raw: Record<string, unknown>, context: Invocation) => {
      const p = await principal(context, String(raw.workspace));

      return { workflows: await host.catalog(p) };
    },
    workflow_describe: async (raw: Record<string, unknown>, context: Invocation) => {
      const p = await principal(context, String(raw.workspace));
      const found = (await host.catalog(p)).find(item => item.id === raw.workflow);

      if (!found) throw new CapabilityError('Workflow unavailable');

      return found;
    },
    workflow_validate: async (raw: Record<string, unknown>, context: Invocation) => {
      const input = intent.parse(raw), p = await principal(context, input.workspace);

      return { valid: true, resolved: await resolve(input, p) };
    },
    workflow_run: async (raw: Record<string, unknown>, context: Invocation) => {
      const input = intent.parse(raw), p = await principal(context, input.workspace);
      const id = digest([input.workspace, context.actor, input.key]);
      // Lookup BEFORE resolving mutable source/deployment/runtime refs.
      const existing = await authority.records.read(id);

      if (existing) {
        if (existing.value.actor !== context.actor || existing.value.launch?.installationId !== p.installationId || existing.value.launch?.policyDigest !== p.policyDigest
          || existing.value.receipt.resolved.sources.some(source => !p.sourceEffects.includes(source.repo))
          || digest(existing.value.receipt.resolved.intent) !== digest(input))
          throw new CapabilityError('Intent key conflict');

        return existing.value.receipt;
      }

      // Admission-only budget/host gate runs before any durable reservation.
      context.signal.throwIfAborted();
      await context.authorize('workflow_run', input);
      const pins = await resolve(input, p);
      let admitted;

      try {
        admitted = await authority.admit(context.actor, receipt.parse({ id, workspace: input.workspace, state: 'dispatching', resolved: pins }), { ...p, sourceEffects: [...p.sourceEffects] });
      } catch (error) {
        // A concurrent creator may have retained older mutable pins. Compare
        // authored intent, not our losing resolution; never replace its pins.
        const winner = await authority.records.read(id);

        if (winner?.value.actor === context.actor && winner.value.launch?.installationId === p.installationId && winner.value.launch?.policyDigest === p.policyDigest
          && digest(winner.value.receipt.resolved.intent) === digest(input)
          && winner.value.receipt.resolved.sources.every(source => p.sourceEffects.includes(source.repo))) return winner.value.receipt;

        throw error;
      }

      if (!admitted.created) return admitted.current.value.receipt;

      const attempted = await authority.update(admitted.current, { phase: 'attempted' });

      // The attempted CAS winner alone sends. Any transport ambiguity leaves
      // attempted retained: reconnects never dispatch it again.
      await host.dispatch(attempted, p);

      return (await authority.records.read(id))!.value.receipt;
    },
    workflow_status: async (raw: Record<string, unknown>, context: Invocation) => (await owned(raw, context)).current.value.receipt,
    workflow_evidence: async (raw: Record<string, unknown>, context: Invocation) => {
      const { p, current } = await owned(raw, context);

      return { id: current.value.receipt.id, evidence: await host.evidence(current, p), rawAccess: 'authorized-host-only' };
    },
  };
}

export type RunnerBinding = {
  actor: string; installationId?: number; hostId?: string; workspace: string; execution: string; runtime: z.infer<typeof resolved>['runtime'];
  provider: NonNullable<z.infer<typeof receipt>['provider']>;
  occurrence: string; contextDigest: string; environmentDigest: string; deadline: number;
};

/** One process, one claim, one engine start. Never reuse this object on restart.
 * There is deliberately no timeout takeover or lease-based replay. */
export function runnerAdmission(authority: AdmissionAuthority, binding: RunnerBinding, now = Date.now) {
  const owner = randomUUID();
  let claimed = false, started = false, stopRequested = false;

  async function matching(current: Versioned | null) {
    if (!current || current.value.actor !== binding.actor || !current.value.launch
      || current.value.launch.installationId !== binding.installationId || current.value.launch.workspace !== binding.workspace
      || current.value.launch.repository !== binding.runtime.repository
      || current.value.receipt.provider !== undefined && digest(current.value.receipt.provider) !== digest(binding.provider)
      || (current.value.launch.kind === 'local-host'
        ? current.value.launch.hostId !== binding.hostId || `local:${current.value.launch.hostId}` !== binding.actor || binding.installationId !== undefined
        : `github:${current.value.launch.userId}` !== binding.actor || binding.hostId !== undefined)
      || current.value.cancellationRequested
      || digest(current.value.receipt.resolved.runtime) !== digest(binding.runtime)
      || binding.provider.repository !== binding.runtime.repository || binding.deadline <= now())
      throw new CapabilityError('Runner binding, cancellation or deadline mismatch');

    return current;
  }

  function ours(current: Versioned) {
    const recovery = current.value.recovery;

    return current.value.phase === 'acknowledged' && recovery?.owner === owner && recovery.state === 'active'
      && recovery.fence === 1 && recovery.contextDigest === binding.contextDigest && recovery.environmentDigest === binding.environmentDigest
      && recovery.deadline === binding.deadline && recovery.occurrence === binding.occurrence
      && digest(current.value.receipt.provider) === digest(binding.provider);
  }

  return {
    async claim() {
      if (claimed || started) throw new CapabilityError('Process claim already consumed');

      const current = await matching(await authority.records.read(binding.execution));

      if (current.value.recovery || !['attempted', 'acknowledged'].includes(current.value.phase)
        || !['dispatching', 'queued'].includes(current.value.receipt.state)) return { admitted: false, current };

      try {
        const next = await authority.update(current, { phase: 'acknowledged',
          receipt: { ...current.value.receipt, state: 'running', provider: binding.provider },
          recovery: { owner, fence: 1, continuations: 0, state: 'active', occurrence: binding.occurrence,
            contextDigest: binding.contextDigest, environmentDigest: binding.environmentDigest, deadline: binding.deadline, observedAt: now() } });

        claimed = true;

        return { admitted: true, current: next };
      } catch {
        // Lost CAS acknowledgment: only this still-live process with its fresh
        // UUID may reconcile. Failure to read is uncertainty, not permission.
        const readback = await matching(await authority.records.read(binding.execution));

        claimed = ours(readback);

        return { admitted: claimed, current: readback };
      }
    },
    /** Observation only, after this process has drained its owned activity. No
     * deadline/cancellation activity check: observing a stop grants no work. */
    async stopped(state: 'failed' | 'canceled', reason: string) {
      // Consume the local permission before any I/O: a lost publication ACK or
      // failed read must never leave this process able to start new activity.
      started = true; stopRequested = true;

      for (let attempt = 0; attempt < 8; attempt++) {
        const current = await authority.records.read(binding.execution);

        if (!current || !claimed || !ours(current)) throw new CapabilityError('Stopped observation fence lost');

        if (current.value.receipt.state === 'completed') return current.value.receipt;

        try {
          return (await authority.update(current, { receipt: { ...current.value.receipt, state,
            result: { ...current.value.receipt.result, stopped: { state, reason, observedAt: now(), nativeCompletion: false } } } })).value.receipt;
        } catch (error) { if (attempt === 7) throw error; }
      }

      throw new CapabilityError('Stopped observation unavailable');
    },
    async start<T>(engine: (owner: string) => Promise<T>): Promise<T> {
      if (!claimed || started) throw new CapabilityError('Engine start not admitted');

      started = true; // Consume before I/O, including rejected or concurrent starts.
      const current = await matching(await authority.records.read(binding.execution));

      if (stopRequested || !ours(current) || current.value.receipt.state !== 'running' || current.value.receipt.result?.stopped !== undefined)
        throw new CapabilityError('Runner fence lost or execution stopped');

      return engine(owner);
    },
  };
}
