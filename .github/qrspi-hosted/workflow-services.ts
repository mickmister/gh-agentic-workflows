import { Ajv } from 'ajv';
import { loadDeployment, type DeploymentRead } from '../../packages/workflow-tools/src/deployment.ts';
import { policies, type Intent } from '../../packages/workflow-tools/src/contracts.ts';
import { AdmissionAuthority, digest, type Admission, type ConditionalRecords } from '../../packages/workflow-tools/src/admission.ts';
import { createRuntimeServices, type ContinuationAdapter, type LifecycleBinding } from '../../packages/workflow-tools/src/runtime-services.ts';
import { actionsHost, type ActionsAPI, type ActionsConfig } from './workflow-actions.ts';
import { Runs, type Record as RunRecord } from './workflow-run.ts';
import { executionBudgetSeconds } from './execution-policy.ts';
import { engine, digest as requestDigest, type Request } from './workflow-contract.ts';

export type WorkflowServicesConfig = {
  deployment: Parameters<typeof loadDeployment>[0];
  actions: ActionsConfig;
  records: ConditionalRecords;
  api: ActionsAPI;
  read: DeploymentRead;
  authorize: LifecycleBinding['authorize'];
  continuation?: ContinuationAdapter;
  /** Existing Actions workspace context owns source binding. This adapter must validate
   * the complete pinned source vector against that trusted context, not payload claims. */
  validateSources: (sources: Awaited<ReturnType<typeof loadDeployment>>['provenance']['sources'], context: unknown) => Promise<void>;
};

/** No local Runs persistence is used. Reuse only the existing provider and validator. */
export async function createWorkflowServices(config: WorkflowServicesConfig) {
  const deployment = await loadDeployment(config.deployment, config.read);
  await config.validateSources(deployment.provenance.sources, config.actions.context);
  const host = actionsHost(new Runs('/unused-shared-lifecycle'), config.actions, config.api);
  const execution = host.execution!;
  const request = (value: Admission): Request => ({ schemaVersion: 1, requestId: value.receipt.id, mode: 'workflow',
    workflow: value.receipt.resolved.definition, inputs: value.receipt.resolved.intent.input,
    workspace: config.actions.workspace, sources: [], policy: { capabilities: execution.capabilities, timeoutSeconds: executionBudgetSeconds } });
  const record = (value: Admission): RunRecord => {
    if (digest(value.receipt.resolved.runtime) !== digest(deployment.provenance.runtime)
      || digest(value.receipt.resolved.sources) !== digest(deployment.provenance.sources)
      || !deployment.workflows.some(item => digest(item.descriptor.definition) === digest(value.receipt.resolved.definition))
      || value.receipt.workspace !== config.actions.workspace.handle) throw new Error('Retained deployment binding mismatch');
    if (!value.admittedAt) throw new Error('Missing retained dispatch time; legacy record requires explicit migration');
    const req = request(value), runId = requestDigest({ requestId: req.requestId });
    return { schemaVersion: 1, runId, requestId: req.requestId, requestDigest: requestDigest({ request: req, runtime: execution.provider.runtime, engine }),
      runtime: execution.provider.runtime, engine, request: req, state: 'uncertain', createdAt: value.admittedAt, updatedAt: value.admittedAt,
      methodologyAcceptance: null };
  };
  const binding: LifecycleBinding = {
    authority: new AdmissionAuthority(config.records), authorize: config.authorize, continuation: config.continuation,
    async catalog(workspace) {
      if (workspace !== config.actions.workspace.handle) throw new Error('Foreign workspace');
      return deployment.workflows.map(value => value.descriptor);
    },
    async resolve(input: Intent) {
      if (input.workspace !== config.actions.workspace.handle) throw new Error('Foreign workspace');
      const selected = deployment.workflows.find(value => value.descriptor.id === input.workflow)?.descriptor;
      if (!selected) throw new Error('Workflow not configured');
      if (!new Ajv({ strict: true }).compile(selected.inputSchema)(input.input)) throw new Error('Invalid workflow inputs');
      // Current Actions provider pins the engine and definition together. Never silently
      // substitute a source SHA for either identity; split releases need caller migration.
      if (deployment.provenance.runtime.repository !== selected.definition.repository || deployment.provenance.runtime.commit !== selected.definition.commit) {
        throw new Error('Actions binding does not yet support split runtime/definition releases');
      }
      const pinned = { intent: input, runtime: deployment.provenance.runtime, definition: selected.definition,
        sources: deployment.provenance.sources, policies: policies.parse({}) };
      const placeholder: Admission = { version: 1, generation: '00000000-0000-4000-8000-000000000000', actor: 'validation', digest: digest(pinned),
        phase: 'known-unsent', receipt: { id: digest(input), workspace: input.workspace, state: 'dispatching', resolved: pinned }, cancellationRequested: false };
      await execution.validate(request(placeholder));
      return pinned;
    },
    provider: {
      async launch(value) { await execution.provider.launch(record(value)); },
      async observe(value, signal) {
        const observation = await execution.provider.status(record(value), signal);
        const evidence = observation.evidence as Record<string, unknown> | undefined;
        const runId = evidence?.runId;
        return { state: observation.state, ...(runId ? { provider: { repository: config.actions.repository, runId: String(runId), attempt: Number(evidence?.attempt) } } : {}),
          result: { observation: evidence ?? null, methodologyAcceptance: null } as any };
      },
      async cancel(value) { await execution.provider.cancel(record(value)); },
      async cancellation(value, signal) {
        const observation = await execution.provider.status(record(value), signal);
        // Pending/failed POST acknowledgement is never proof of non-delivery.
        return ['completed', 'failed', 'canceled'].includes(observation.state) ? 'confirmed' : 'uncertain';
      },
    },
  };
  return createRuntimeServices(binding);
}
