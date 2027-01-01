import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { jsonObject, receipt, commit, repository } from '../../workflow-tools/src/contracts.ts';
import { sameRemoteScope, remoteDigest, stableJson, validateRemoteRecord, type RemoteRecord } from '../../workflow-tools/src/remote-contract.ts';
import { githubRemoteHost, remoteBinding, type RemoteBinding } from '../../workflow-tools/src/remote-github.ts';
import type { RemoteRecords } from '../../workflow-tools/src/remote-services.ts';

export const receivingFacts = z.strictObject({ repository, ref: z.string(), sha: commit, workflow: z.string(),
  actorId: z.string().regex(/^\d+$/), actor: z.string().min(1), runId: z.string().regex(/^\d+$/), attempt: z.number().int().positive(),
  event: z.literal('workflow_dispatch') });
export type ReceivingFacts = z.infer<typeof receivingFacts>;
const claimSchema = z.strictObject({ owner: z.string().uuid(), fence: z.literal(1), specDigest: z.string().regex(/^[a-f0-9]{64}$/),
  contextDigest: z.string().regex(/^[a-f0-9]{64}$/), deadline: z.number().int().positive() });

export type RemoteRunnerClaim = z.infer<typeof claimSchema>;

export function runnerClaim(record: RemoteRecord): RemoteRunnerClaim | undefined {
  const raw = record.receipt.result?.remoteRunner;

  return raw === undefined ? undefined : claimSchema.parse(raw);
}

/** Current account or historical App authentication plus independently queried provider facts.
 * Never trust event payload, admission or a green job alone as authority. */
export async function verifyRemoteStart(record: RemoteRecord, facts: ReceivingFacts, binding: RemoteBinding,
  token: string, signal: AbortSignal, fetcher: typeof fetch = fetch) {
  const spec = record.specification;

  if (record.phase !== 'attempted' || record.actor !== `github:${facts.actorId}` || !sameRemoteScope(record, binding)
    || spec.deployment.repository !== facts.repository || spec.deployment.ref !== facts.ref || spec.deployment.commit !== facts.sha
    || facts.workflow !== `${facts.repository}/${spec.deployment.workflow}@${facts.ref}` || facts.attempt !== 1)
    throw Error('Receiving deployment/actor/ref/SHA/attempt mismatch');

  const context = { callId: randomUUID(), actor: record.actor, signal, services: {}, async authorize() {} };
  const host = githubRemoteHost({ async binding() { return remoteBinding.parse(binding); }, async token() { return token; }, async thread() { return spec.thread; } }, fetcher);
  const principal = await host.principal(context);

  await host.authorize(spec, principal);
  const response = await fetcher(`https://api.github.com/repos/${facts.repository}/actions/runs/${facts.runId}/attempts/${facts.attempt}`, {
    redirect: 'error', signal, headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' } });

  if (!response.ok) throw Error('Receiving provider facts unavailable');

  const text = await response.text();

  if (text.length > 1000000) throw Error('Receiving provider facts exceed bound');

  const run = JSON.parse(text);

  if (String(run.id) !== facts.runId || run.run_attempt !== facts.attempt || run.repository?.full_name !== facts.repository
    || run.head_sha !== facts.sha || `refs/heads/${run.head_branch}` !== facts.ref || String(run.actor?.id) !== facts.actorId
    || String(run.triggering_actor?.id) !== facts.actorId || run.actor?.login !== facts.actor || run.event !== 'workflow_dispatch'
    || run.path !== spec.deployment.workflow || !['queued', 'in_progress'].includes(run.status)) throw Error('Actual receiving provider mismatch');

  return principal;
}

/** One process, one CAS, no lease expiry takeover. Lost claim ACK NEVER starts.
 * New attempts retain history but cannot repeat native/source effects. */
export async function claimRemoteRunner(records: RemoteRecords, id: string, digest: string, facts: ReceivingFacts,
  verify: (record: RemoteRecord) => Promise<unknown>, now = Date.now) {
  const row = await records.read(id);

  if (!row) throw Error('Remote execution unavailable in allowed namespace');

  const value = await validateRemoteRecord(row.value);

  if (value.specDigest !== digest) throw Error('Remote specification digest mismatch');

  await verify(value);

  if (runnerClaim(value) || !['dispatching', 'queued'].includes(value.receipt.state)) throw Error('Remote runner already claimed or settled');

  if (!value.specification.execution) throw Error('Historical remote record lacks admitted execution settings; cannot execute');

  const provider = { repository: facts.repository, runId: facts.runId, attempt: facts.attempt };
  const claim: RemoteRunnerClaim = { owner: randomUUID(), fence: 1, specDigest: digest,
    contextDigest: await remoteDigest(facts), deadline: now() + value.specification.execution.timeoutSeconds * 1000 };
  const next = await records.replace(id, row.version, { ...value, receipt: { ...value.receipt, provider, state: 'running',
    result: { ...value.receipt.result, remoteRunner: claim, providerObservation: { status: 'in_progress', nativeCompletion: false } } } });

  if (!next) throw Error('Stale remote runner claim');

  // No catch/readback that grants permission following an uncertain write ACK.
  let started = false;

  async function owned() {
    const current = await records.read(id);

    if (!current || current.value.specDigest !== digest || stableJson(runnerClaim(current.value)) !== stableJson(claim)
      || stableJson(current.value.receipt.provider) !== stableJson(provider)) throw Error('Stale remote runner fence/provider');

    return current;
  }

  return { claim, record: next.value,
    async active() {
      const current = await owned();

      if (now() >= claim.deadline || current.value.receipt.state !== 'running') throw Error('Remote runner stopped or expired');

      await verify(current.value);
    },
    async start<T>(execute: () => Promise<T>) {
      if (started) throw Error('Remote runner start already consumed');

      started = true;
      const current = await owned();

      if (now() >= claim.deadline || current.value.receipt.state !== 'running') throw Error('Remote runner unavailable');

      await verify(current.value);

      return execute();
    },
    async retain(state: z.infer<typeof receipt>['state'], result: z.infer<typeof jsonObject>) {
      const current = await owned();

      if (current.value.receipt.state === 'completed') throw Error('Remote completion immutable');

      if (state === 'completed' && (result.nativeCompletion !== true || result.independentEvidenceVerified !== true || result.deliveryVerified !== true))
        throw Error('Native independent evidence and delivery required, not a green job');

      if (['remoteRunner', 'providerObservation'].some(key => key in result)) throw Error('Cannot replace runner/provider identity');

      const retained = await records.replace(id, current.version, { ...current.value, receipt: { ...current.value.receipt, state,
        result: { ...current.value.receipt.result, ...result } } });

      if (!retained) throw Error('Stale remote retention write');

      return retained.value;
    },
  };
}
