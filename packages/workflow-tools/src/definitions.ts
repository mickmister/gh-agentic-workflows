import { createDefineWrapperWithContext, RpcFunctionsCollectorBase } from 'devframe/rpc';
import { z } from 'zod';
import { name, pin, path, commit, repository, jsonObject, intent, descriptor, resolved, receipt, handle } from './contracts.ts';
import { agentResultInput, agentResultDescription, ResultValidationError } from './agent-result.ts';
import { agentInvocationInput, agentInvocationOutput } from './agent-invocation-contract.ts';

export class CapabilityError extends Error {}
export type Invocation = { actor: string; nativeWorkflow?: { execution: string }; callId: string; signal: AbortSignal;
  authorize(tool: string, input: Record<string, unknown>): Promise<void>;
  services: Record<string, (input: Record<string, unknown>, context: Invocation) => Promise<unknown>>;
};
const define = createDefineWrapperWithContext<Invocation>();

function capability<N extends string>(id: N, description: string, input: z.ZodObject, output: z.ZodObject, effect: 'read' | 'action') {
  return define({ name: id, type: effect === 'read' ? 'query' : 'action', args: [input] as const, returns: output,
    agent: { title: id.replaceAll('_', ' '), description, safety: effect },
    setup(context) { return { async handler(raw: Record<string, unknown>) {
      context.signal.throwIfAborted();
      const value = input.parse(raw);

      if (!context.actor || !context.callId) throw new CapabilityError('Unbound invocation');

      if (id === 'agent_invoke' && (!context.nativeWorkflow || context.nativeWorkflow.execution !== value.execution_ref)) throw new CapabilityError('Native workflow host context required');

      await context.authorize(id, value); context.signal.throwIfAborted();
      const service = context.services[id];

      if (!service) throw new CapabilityError('Capability is not configured');

      return output.parse(await service(value, context));
    } }; },
  });
}

const selected = z.strictObject({ workspace: name, workflow: name });
const draft = z.strictObject({ workspace: name, repo: name, branch: z.string().min(1).max(200), commit, files: z.array(path), diff: z.string() });
// Flat protocol, mutually exclusive draft/intent fields.
const validationInput = z.strictObject({ workspace: name, mode: z.literal('draft').optional(),
  workflow: name.optional(), key: name.optional(), input: jsonObject.optional(), repo: name.optional(), branch: z.string().min(1).max(200).optional(), commit: commit.optional(),
}).refine(value => value.mode === 'draft'
  ? !!value.repo && !!value.branch && !!value.commit && value.workflow === undefined && value.key === undefined && value.input === undefined
  : !!value.workflow && !!value.key && value.input !== undefined && value.repo === undefined && value.branch === undefined && value.commit === undefined, 'Select exact draft or flat execution intent');
const validationOutput = z.strictObject({ valid: z.literal(true), resolved: resolved.optional(),
  draft: z.strictObject({ branch: z.string().min(1).max(200), commit }).optional(), definition: pin.optional(),
}).refine(value => value.resolved !== undefined ? value.draft === undefined && value.definition === undefined : value.draft !== undefined);
const registration = z.strictObject({ descriptor: descriptor.omit({ definition: true }), definition: path, resources: z.array(path),
  execution: z.strictObject({ adapter: z.literal('native-read'), capabilities: z.array(z.literal('agent-invoke')).max(1) }) });

export const definitions = [
  capability('agent_invoke', 'Internal native-workflow-only single agent turn. Stable identities and session references do not grant tool authority. Not available to ordinary workers.', agentInvocationInput, agentInvocationOutput, 'action'),
  capability('agent_result_submit', agentResultDescription, z.fromJSONSchema({ ...agentResultInput, required: [...agentResultInput.required] }) as z.ZodObject,
    z.strictObject({ receipt: z.strictObject({ id: z.string(), invocation: z.string(), session: z.string(), occurrence: z.string(), contextDigest: z.string(), schemaDigest: z.string(), payloadDigest: z.string() }) }), 'action'),
  capability('workflow_list', 'Discover authorized deployment-owned workflows and exact definitions. Interpret inputSchema/outputSchema using interfaceEncoding: json-schema or spec-kit-native declaration maps, never as execution permission.', z.strictObject({ workspace: name }), z.strictObject({ workflows: z.array(descriptor) }), 'read'),
  capability('workflow_describe', 'Describe one authorized workflow and pinned resources/effects. interfaceEncoding distinguishes JSON Schema from spec-kit-native declaration maps; native validation belongs to Spec Kit.', selected, descriptor, 'read'),
  capability('workflow_validate', 'Read-only validation. Flat execution intent resolves pins. mode=draft requires workspace, repo, branch, commit only and runs pinned Spec Kit validation on the exact isolated bundle. Does not reserve, publish or activate.', validationInput, validationOutput, 'read'),
  capability('workflow_run', 'Admit an intent once and return its durable handle. Retain key across reconnects; reconcile uncertain effects instead of replaying.', intent, receipt, 'action'),
  capability('workflow_status', 'Read actor-authorized retained execution/process state; job completion does not grant approval.', handle, receipt, 'read'),
  capability('workflow_evidence', 'Read compact authorized evidence and exact locators, not raw private payloads.', handle, z.strictObject({ id: z.string(), evidence: jsonObject, rawAccess: z.literal('authorized-host-only') }), 'read'),
  capability('workflow_wait', 'Observe for a bounded period. Observation timeout never cancels execution.', handle.extend({ timeoutSeconds: z.number().min(0).max(86400) }), z.strictObject({ outcome: z.enum(['timeout', 'settled']), receipt }), 'read'),
  capability('workflow_cancel', 'Request cancellation of exact admitted execution. A request is not confirmation or rollback.', handle, receipt, 'action'),
  capability('workflow_continue', 'Continue same process using immutable submitted-response locator. Never infer approval from a boolean or draft.', handle.extend({ response: z.string().min(1).max(2000) }), receipt, 'action'),
  capability('workflow_read', 'Read exact deployment-owned graph and resource closure before editing. Interpret native interfaces using interfaceEncoding.', selected,
    z.strictObject({ definition: descriptor, files: z.array(z.strictObject({ path, version: commit, text: z.string() })) }), 'read'),
  capability('workflow_write', 'Write complete catalog-ordered bundle into private immutable draft. Returned commit is a draft version, not a Git object. Null expected is create-only. Optional registration adds a native-read catalog entry but grants no execution permission. Existing entry metadata remains unchanged.',
    z.strictObject({ workspace: name, repo: name, registration: registration.optional(), files: z.array(z.strictObject({ path, expected: commit.nullable(), text: z.string() })).min(1).refine(files => new Set(files.map(file => file.path)).size === files.length, 'Duplicate path') }), draft, 'action'),
  capability('workflow_publish', 'Publish exact draft under selected existing policy after pinned validation. Does not change running pins or execution grants. Uncertain effects permit read-only reconciliation, not replay.',
    z.strictObject({ workspace: name, repo: name, branch: z.string().min(1).max(200), commit }),
    z.strictObject({ state: z.enum(['published', 'pull-request', 'uncertain']), definition: pin.optional(), url: z.string().url().optional(), activation: z.string() }), 'action'),
  capability('workspace_onboard', 'Reuse/provision a canonical workspace under selected storage policy. Local attachment and remote creation remain distinct; never infer a fork from origin.',
    z.strictObject({ key: name, profile: name, workspace: name,
      repositories: z.array(z.strictObject({ member: name, repository, ref: z.string().min(1).max(200) })).min(1)
        .refine(items => new Set(items.map(item => item.member)).size === items.length && new Set(items.map(item => item.repository.toLowerCase())).size === items.length, 'Duplicate source binding') }),
    z.strictObject({ workspace: name, workspaceRef: z.string().min(1), storage: z.string().min(1), created: z.boolean() }), 'action'),
] as const;
export type ToolName = typeof definitions[number]['name'];
export type ContextFactory = (callId: string, signal: AbortSignal) => Promise<Invocation>;

export function definitionFor(name: string) { const definition = definitions.find(value => value.name === name);

  if (!definition) throw new CapabilityError('Unknown capability');

  return definition; }

export async function invoke(context: Invocation, tool: string, raw: unknown): Promise<z.infer<typeof jsonObject>> {
  const definition = definitionFor(tool), collector = new RpcFunctionsCollectorBase<Record<string, (input: unknown) => Promise<unknown>>, Invocation>(context);

  collector.register(definition); const handler = await collector.getHandler(definition.name);

  return jsonObject.parse(await handler(raw));
}

export function failure(error: unknown) {
  return { content: [{ type: 'text' as const, text: error instanceof CapabilityError || error instanceof ResultValidationError ? error.message
    : error instanceof Error && error.name === 'AbortError' ? 'Invocation cancelled; inspect retained effects before any retry'
      : 'Capability failed; inspect authorized host evidence before retrying' }], isError: true as const };
}
