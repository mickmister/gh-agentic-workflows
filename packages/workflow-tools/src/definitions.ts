import { createDefineWrapperWithContext, RpcFunctionsCollectorBase } from 'devframe/rpc';
import { z } from 'zod';
import { name, pin, path, commit, repository, jsonObject, intent, descriptor, resolved, receipt, handle } from './contracts.ts';
import { agentResultInput, agentResultDescription, ResultValidationError } from './agent-result.ts';

import { agentInvocationInput, agentInvocationOutput } from './agent-invocation-contract.ts';

export class CapabilityError extends Error {}
export type Invocation = {
  actor: string;
  /** Trusted host binding, never copied from caller JSON or ordinary worker context. */
  nativeWorkflow?: { execution: string };
  callId: string;
  signal: AbortSignal;
  /** Trusted host authorization resolves both workspace selectors and scoped handles. */
  authorize(tool: string, input: Record<string, unknown>): Promise<void>;
  services: Record<string, (input: Record<string, unknown>, context: Invocation) => Promise<unknown>>;
};
const define = createDefineWrapperWithContext<Invocation>();
function capability<N extends string>(
  id: N, description: string, input: z.ZodObject, output: z.ZodObject, effect: 'read' | 'action',
) {
  return define({
    name: id, type: effect === 'read' ? 'query' : 'action', args: [input] as const, returns: output,
    agent: { title: id.replaceAll('_', ' '), description, safety: effect },
    setup(context) {
      return { async handler(raw: Record<string, unknown>) {
        context.signal.throwIfAborted();
        // Devframe validates without applying defaults/transforms. Normalize explicitly.
        const value = input.parse(raw);
        if (!context.actor || !context.callId) throw new CapabilityError('Unbound invocation');
        if (id === 'agent_invoke' && (!context.nativeWorkflow || context.nativeWorkflow.execution !== value.execution_ref)) throw new CapabilityError('Native workflow host context required');
        await context.authorize(id, value);
        context.signal.throwIfAborted();
        const service = context.services[id];
        if (!service) throw new CapabilityError('Capability is not configured');
        const result = output.parse(await service(value, context));
        // Preserve completed effect receipts even if cancellation arrived during the effect.
        return result;
      } };
    },
  });
}
const selected = z.strictObject({ workspace: name, workflow: name });
const draft = z.strictObject({ workspace: name, repo: name, branch: z.string().min(1).max(200), commit, files: z.array(path), diff: z.string() });

/** The sole capability/schema definitions. Adapters project these, never copy them. */
export const definitions = [
  capability('agent_invoke', 'Internal native-workflow-only single agent turn. Stable invocation/business generation and opaque session references do not grant tool authority. Not available to ordinary workers.',
    agentInvocationInput, agentInvocationOutput, 'action'),
  capability('agent_result_submit', agentResultDescription,
    z.fromJSONSchema({ ...agentResultInput, required: [...agentResultInput.required] }) as z.ZodObject,
    z.strictObject({ receipt: z.strictObject({ id: z.string(), invocation: z.string(), session: z.string(), occurrence: z.string(), contextDigest: z.string(), schemaDigest: z.string(), payloadDigest: z.string() }) }), 'action'),
  capability('workflow_list', 'Discover authorized deployment-owned workflows and exact definitions. Interpret inputSchema/outputSchema using interfaceEncoding: json-schema (legacy default), or spec-kit-native declaration maps; never treat native maps as JSON Schema or execution permission.',
    z.strictObject({ workspace: name }), z.strictObject({ workflows: z.array(descriptor) }), 'read'),
  capability('workflow_describe', 'Describe one authorized workflow and its pinned resource/effect metadata. interfaceEncoding distinguishes JSON Schema from spec-kit-native input/output declarations; native validation belongs to Spec Kit, not a JSON Schema validator.', selected, descriptor, 'read'),
  capability('workflow_validate', 'Resolve a workflow intent read-only; does not reserve an identity, dispatch or approve methodology.',
    intent, z.strictObject({ valid: z.literal(true), resolved }), 'read'),
  capability('workflow_run', 'Admit an intent once and return its durable handle. Retain key across reconnects; reconcile uncertain effects instead of replaying.', intent, receipt, 'action'),
  capability('workflow_status', 'Read the actor-authorized retained execution/process state; job completion does not grant approval.', handle, receipt, 'read'),
  capability('workflow_evidence', 'Read compact authorized evidence and exact locators, not raw private payloads.', handle,
    z.strictObject({ id: z.string(), evidence: jsonObject, rawAccess: z.literal('authorized-host-only') }), 'read'),
  capability('workflow_wait', 'Observe for a bounded period. Observation timeout never cancels workflow execution.',
    handle.extend({ timeoutSeconds: z.number().min(0).max(86400) }),
    z.strictObject({ outcome: z.enum(['timeout', 'settled']), receipt }), 'read'),
  capability('workflow_cancel', 'Request provider cancellation of the exact admitted execution. A request is not confirmation or rollback.', handle, receipt, 'action'),
  capability('workflow_continue', 'Continue the same process using an immutable submitted-response locator. Never infer approval from a boolean or draft.',
    handle.extend({ response: z.string().min(1).max(2000) }), receipt, 'action'),
  capability('workflow_read', 'Read a deployment-owned workflow and its exact resource closure before editing. Interpret definition inputSchema/outputSchema according to interfaceEncoding, not always as JSON Schema.', selected,
    z.strictObject({ definition: descriptor, files: z.array(z.strictObject({ path, version: commit, text: z.string() })) }), 'read'),
  capability('workflow_write', 'Create/edit a deployment workflow file bundle in an isolated draft. Null expected version is create-only; an edit does not activate it.',
    z.strictObject({ workspace: name, repo: name, files: z.array(z.strictObject({ path, expected: commit.nullable(), text: z.string().max(256000) })).min(1).max(32)
      .refine(files => new Set(files.map(file => file.path)).size === files.length, 'Duplicate path') }), draft, 'action'),
  capability('workflow_publish', 'Publish an exact draft under configured explicit, pull-request or automatic policy. Does not change running process pins.',
    z.strictObject({ workspace: name, repo: name, branch: z.string().min(1).max(200), commit }),
    z.strictObject({ state: z.enum(['published', 'pull-request', 'uncertain']), definition: pin, url: z.string().url().optional() }), 'action'),
  capability('workspace_onboard', 'Reuse/provision a canonical workspace under selected storage policy. Local attachment and remote creation remain distinct; never infer a fork from origin.',
    z.strictObject({ key: name, profile: name, workspace: name,
      repositories: z.array(z.strictObject({ member: name, repository, ref: z.string().min(1).max(200) })).min(1).max(16)
        .refine(items => new Set(items.map(item => item.member)).size === items.length && new Set(items.map(item => item.repository.toLowerCase())).size === items.length, 'Duplicate source binding') }),
    z.strictObject({ workspace: name, workspaceRef: z.string().min(1), storage: z.string().min(1), created: z.boolean() }), 'action'),
] as const;

export type ToolName = typeof definitions[number]['name'];
export type ContextFactory = (callId: string, signal: AbortSignal) => Promise<Invocation>;
export function definitionFor(name: string) {
  const definition = definitions.find(value => value.name === name);
  if (!definition) throw new CapabilityError('Unknown capability');
  return definition;
}
export async function invoke(context: Invocation, tool: string, raw: unknown): Promise<z.infer<typeof jsonObject>> {
  const definition = definitionFor(tool);
  // Fresh collector/context per invocation prevents one actor's setup leaking into another.
  const collector = new RpcFunctionsCollectorBase<Record<string, (input: unknown) => Promise<unknown>>, Invocation>(context);
  collector.register(definition);
  const handler = await collector.getHandler(definition.name);
  return jsonObject.parse(await handler(raw));
}
export function failure(error: unknown) {
  return { content: [{ type: 'text' as const, text: error instanceof CapabilityError || error instanceof ResultValidationError ? error.message
    : error instanceof Error && error.name === 'AbortError' ? 'Invocation cancelled; inspect retained effects before any retry'
      : 'Capability failed; inspect authorized host evidence before retrying' }], isError: true as const };
}
