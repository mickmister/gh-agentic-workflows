import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AdmissionAuthority, digest as authorityDigest, type Versioned } from '../../../../packages/workflow-tools/src/admission.ts';
import { RecoveryAuthority } from '../../../../packages/workflow-tools/src/recovery.ts';
import { AgentInvocationService, bytesDigest, type AgentTurnHost } from '../../../../packages/workflow-tools/src/agent-invocation.ts';
import { invoke } from '../../../../packages/workflow-tools/src/definitions.ts';
import { digest, equal, type ExecutionScope, type Unit } from './contracts.js';
import { GoalStore } from './store.js';

export type Role = 'planner' | 'implementer' | 'reviewer';
export type InvocationReceipt<T> = { invocation: string; actor: string; value: T };
export type InvocationResources = { repository: string; commit: string; definition: string; closure: Record<string, string>; prompt: Record<Role, string>; schema: Record<Role, string>; policy: Record<Role, string> };
/** Constructor-only binding: actor/host/resource authority cannot arrive in normal workflow inputs. */
export class Invocations {
  readonly authority: AdmissionAuthority;
  readonly recovery: RecoveryAuthority;
  readonly service: AgentInvocationService;
  constructor(readonly store: GoalStore, readonly host: AgentTurnHost, readonly resources: InvocationResources, readonly actors: Record<Role, string>, readonly model: string) {
    if (actors.implementer === actors.reviewer) throw Error('independent reviewer identity required');

    this.authority = new AdmissionAuthority(store.records());
    this.recovery = new RecoveryAuthority(this.authority, { async readCheckpoint() { return null; }, async writeCheckpoint() { throw Error('archive restoration not configured'); } });
    const pinnedHost: AgentTurnHost = { ...host,
      resource: async (parent, ref) => {
        const resource = await host.resource(parent, ref);

        if (!resources.closure[ref] || digest(resource.text) !== resources.closure[ref]) throw Error('resource closure mismatch');

        return resource;
      },
    };

    this.service = new AgentInvocationService(this.authority, this.recovery, pinnedHost);
  }
  private async parent(role: Role, key: string, payload: unknown, workspace: string) {
    const pin = { repository: this.resources.repository, commit: this.resources.commit, path: this.resources.definition };
    let parent = (await this.authority.admit(this.actors[role], { id: 'candidate', workspace, state: 'running', resolved: {
      intent: { workspace, key: digest([key, role]), workflow: 'grouped-authored', input: { role, key, payloadDigest: digest(payload) } },
      runtime: pin, definition: pin, sources: [], policies: { standaloneResult: 'receipt', onboardingStorage: 'configured-store', workflowPublication: 'explicit' },
    } })).current;

    if (parent.value.phase === 'known-unsent') parent = await this.authority.update(parent, { phase: 'acknowledged' });

    if (!parent.value.recovery) parent = await this.recovery.begin(parent, { owner: randomUUID(), occurrence: role,
      contextDigest: digest([role, key]), environmentDigest: digest(this.resources), deadline: Date.now() + 3600_000 });

    // No expiry-based takeover. An uncertain native turn stays uncertain.
    return parent;
  }
  async run<T>(role: Role, key: string, payload: unknown, schema: z.ZodType<T>): Promise<InvocationReceipt<T>> {
    const p = payload as { scope?: ExecutionScope; unit?: Unit; view?: { start: { workspace: string } } };

    const authorizeScope = async () => {
      if (role === 'planner') return;

      if (!p.scope || !p.unit || !equal(await this.store.execution(p.scope.goal, p.scope.actor, p.unit), p.scope)) throw Error('foreign invocation execution admission');

      if (key !== `${p.scope.binding}:generation:${p.scope.generation}:repair:0` && key !== `${p.scope.binding}:generation:${p.scope.generation}:repair:1`) throw Error('foreign invocation occurrence');
    };

    await authorizeScope();
    const workspace = p.scope?.workspace ?? p.view?.start.workspace;

    if (!workspace) throw Error('invocation workspace authority required');

    const parent = await this.parent(role, key, payload, workspace), execution = parent.value.receipt.id;
    const binding = { actor: this.actors[role], execution, owner: parent.value.recovery!.owner, fence: parent.value.recovery!.fence, signal: new AbortController().signal };
    const input = { execution_ref: execution, invocation_key: 'primary', logical_generation: 'v1', harness: this.host.harness, model: this.model,
      prompt_ref: this.resources.prompt[role], result_schema_ref: this.resources.schema[role], tool_policy_ref: this.resources.policy[role], payload: JSON.stringify(payload) };
    // The actual common validated Devframe capability path, not a fixture phase returning JSON.
    const result = await invoke({ actor: binding.actor, callId: digest([key, role]), signal: binding.signal, nativeWorkflow: { execution },
      authorize: async () => { await authorizeScope(); await this.recovery.assertActive(execution, binding.owner, binding.fence); },
      services: { agent_invoke: raw => this.service.invoke(raw, binding) },
    }, 'agent_invoke', input);
    const output = result as Awaited<ReturnType<AgentInvocationService['invoke']>>;

    if (output.validation !== 'valid' || !output.result_receipt) throw Error('sealed invocation result required');

    const invocation = z.object({ invocation: z.string() }).parse(output.result_receipt).invocation;

    await this.verify(invocation, role, output.result);

    return { invocation, actor: binding.actor, value: schema.parse(output.result) };
  }
  /** Real retained authority records are completion authority, not a caller-created typed receipt. */
  async verify(invocation: string, role: Role, expectedPayload?: unknown, expected?: { key: string; workspace: string; scope: unknown; unit: unknown }): Promise<Versioned> {
    const row = await this.authority.records.read(invocation), seal = row?.value.sealedResult;

    if (!row || row.value.actor !== this.actors[role] || row.value.receipt.state !== 'completed' || !seal) throw Error('unqualified invocation identity/result');

    const input = row.value.receipt.resolved.intent.input;

    if (input.prompt_ref !== this.resources.prompt[role] || input.result_schema_ref !== this.resources.schema[role] || input.tool_policy_ref !== this.resources.policy[role]) throw Error('foreign role resource');

    const retainedResources = input.resources as ({ pin: { path: string }; hash: string } | null)[];

    for (const resource of retainedResources ?? []) {
      if (!resource) continue;

      const current = await this.host.resource(row, resource.pin.path);

      if (bytesDigest(current.text) !== resource.hash || digest(current.text) !== this.resources.closure[resource.pin.path]) throw Error('resource closure mismatch');
    }

    const parent = await this.authority.records.read(String(input.execution_ref));

    if (!parent || parent.value.actor !== row.value.actor || parent.value.receipt.resolved.intent.input.role !== role) throw Error('foreign invocation parent');

    if (expected) {
      const supplied = JSON.parse(String(input.payload));
      const intent = parent.value.receipt.resolved.intent;

      if (intent.workspace !== expected.workspace || intent.input.key !== expected.key || input.logical_generation !== 'v1'
        || intent.input.payloadDigest !== digest(supplied) || !equal(supplied.scope, expected.scope) || !equal(supplied.unit, expected.unit)) throw Error('foreign invocation occurrence/scope');
    }

    if (expectedPayload !== undefined && !equal(seal.payload, expectedPayload)) throw Error('sealed payload mismatch');

    if (seal.binding.invocation !== invocation || seal.receipt.payloadDigest !== await import('../../../../packages/workflow-tools/src/agent-result.ts').then(m => m.resultDigest(seal.payload))) throw Error('corrupt result seal');

    return row;
  }
}
