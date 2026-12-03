import { z } from 'zod';
import { receipt, resolved } from './contracts.ts';
import type { ExecutionBinding, Receipt } from './host.ts';

/** Structural boundary to the released source-owned provider; no second dispatch protocol. */
type NativeRecord = {
  runId: string; requestId: string; requestDigest: string; request: unknown; runtime: string;
  schemaVersion: 1; engine: unknown; state: string; createdAt: string; updatedAt: string; methodologyAcceptance: null;
};
type Provider = {
  launch(record: NativeRecord): Promise<unknown>;
  status(record: NativeRecord, signal?: AbortSignal): Promise<{ state: string; provider?: { id: string }; evidence?: unknown }>;
  cancel(record: NativeRecord): Promise<void>;
};
export type ActionsRuntime = {
  validateRequest(input: unknown): unknown;
  digest(input: unknown): string;
  engine: unknown;
  provider: Provider;
  validate(input: unknown): Promise<unknown>;
};
/** Supply runtime from a qualified pinned installation, not a path supplied by the model.
 * runtime.validate is the source-owned Actions host validator, including AJV and moved-ref check.
 */
export function bindActionsExecution(runtime: ActionsRuntime, config: {
  repository: string; release: string; workspace: { handle: string; ref: string }; capabilities: string[]; timeoutSeconds: number;
}): ExecutionBinding {
  function request(value: z.infer<typeof resolved>, id: string) {
    // Current supported hosted executor requires definition and runtime at the SAME checkout.
    // Reject split deployments rather than silently dispatching candidate YAML as runtime code.
    if (value.runtime.commit !== config.release || value.runtime.repository !== config.repository || value.definition.repository !== config.repository || value.runtime.commit !== value.definition.commit) throw new Error('Installed Actions executor does not support split runtime/definition checkouts');
    return runtime.validateRequest({ schemaVersion: 1, requestId: id, mode: 'workflow', workflow: value.definition,
      inputs: value.intent.input, workspace: config.workspace, sources: [],
      policy: { capabilities: config.capabilities, timeoutSeconds: config.timeoutSeconds } });
  }
  function record(value: Receipt): NativeRecord {
    const native = request(value.resolved, value.id);
    return { schemaVersion: 1, runId: runtime.digest({ requestId: value.id }), requestId: value.id,
      requestDigest: runtime.digest({ request: native, runtime: 'github-actions', engine: runtime.engine }),
      request: native, runtime: 'github-actions', engine: runtime.engine, state: value.state,
      // Correlation uses exact request ID, commit, authenticated provider actor and ref, not elapsed time.
      createdAt: '1970-01-01T00:00:00.000Z', updatedAt: '1970-01-01T00:00:00.000Z', methodologyAcceptance: null };
  }
  return {
    async validate(value) { await runtime.validate(request(value, 'validation')); },
    async launch(value) {
      const ack = await runtime.provider.launch(record(value));
      if (!ack || typeof ack !== 'object' || !('id' in ack) || ack.id !== record(value).runId) throw new Error('Missing or malformed dispatch acknowledgement');
    },
    async observe(value, signal) {
      const update = await runtime.provider.status(record(value), signal);
      const evidence = update.evidence as { correlation?: string; runId?: number; attempt?: number } | undefined;
      const provider = evidence?.correlation === 'verified' && Number.isSafeInteger(evidence.runId) && Number(evidence.runId) > 0
        && Number.isSafeInteger(evidence.attempt) && Number(evidence.attempt) > 0
        ? { repository: config.repository, runId: String(evidence.runId), attempt: Number(evidence.attempt) } : undefined;
      if (update.state !== 'uncertain' && !provider) throw new Error('Missing exact provider observation receipt');
      return receipt.parse({ ...value, state: update.state, ...(provider ? { provider } : {}),
        ...(update.evidence ? { result: update.evidence } : {}) });
    },
    async cancel(value) { await runtime.provider.cancel(record(value)); },
  };
}
