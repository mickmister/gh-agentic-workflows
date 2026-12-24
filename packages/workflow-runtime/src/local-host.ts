import { randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { createWorkflowMcpHandler } from '../../workflow-tools/src/mcp.ts';
import { workflowServices } from '../../workflow-tools/src/workflow-services.ts';
import { AdmissionAuthority, digest } from '../../workflow-tools/src/admission.ts';
import { RecoveryAuthority } from '../../workflow-tools/src/recovery.ts';
import { descriptor, developmentInput } from '../../workflow-tools/src/contracts.ts';
import { localProfile, type LocalProfile } from './local-profile.ts';
import type { ConditionalRecords } from '../../workflow-tools/src/admission.ts';
import type { CheckpointObjects } from '../../workflow-tools/src/recovery.ts';
import { createR2ExecutionRecords } from './r2-records.ts';
import { deriveStorageCredentials, credentialProvider } from './r2-credentials.ts';
import { runDevelopment } from './development-native.ts';
import { bounded, retainHostFact, evidenceObservation, requireAdmissionBudget, type HostFact } from './local-lifecycle.ts';
import { validateLocalRoots, readPrivateFile } from './local-files.ts';
import { sourceNetworkEnvironment } from './local-network.ts';
import { nativeEvidencePlan, bytesHash } from './local-evidence.ts';

const exec = promisify(execFile);

/** Trusted lifetime, not a scheduler. No restart adoption or implicit replay.
 * Node cannot sandbox a malicious same-UID process: roots must be host-exclusive. */
/** Trusted embedding/test seams only: never parsed from profiles or tool data. */
export interface LocalHostDependencies {
  records?: ConditionalRecords & CheckpointObjects & { destroy(): void };
  evidence?: Pick<S3Client, 'send' | 'destroy'>;
  run?: typeof runDevelopment;
  /** Trusted deterministic clocks/budgets, never profile authority. */
  now?: () => number;
  budgets?: { retentionMs?: number; observationMs?: number; shutdownMs?: number };
}

export async function createLocalHost(raw: LocalProfile, env: NodeJS.ProcessEnv, dependencies: LocalHostDependencies = {}) {
  const profile = localProfile.parse(raw), token = env[profile.service.tokenVariable];

  if (!token || Buffer.byteLength(token) < 32) throw Error('Host bearer credential required');

  const networkEnv = sourceNetworkEnvironment(profile.network, profile.source, env);

  await validateLocalRoots(profile, { runtime: profile.execution.runtime.commit, source: profile.sourceCommit,
    remote: `https://github.com/${profile.source.repository}.git` }, AbortSignal.timeout(10000));
  const lifetime = new AbortController(), credentials = deriveStorageCredentials(profile.execution.storage, env);
  const rawRecords = dependencies.records ?? createR2ExecutionRecords({ ...profile.execution.storage, scope: profile.execution.workspace,
    prefix: profile.execution.storage.authorityPrefix, credentials: credentials.authority, signal: lifetime.signal });
  const outstanding = new Map<Promise<unknown>, string>();

  const tracked = <T>(id: string, work: Promise<T>) => {
    outstanding.set(work, id);
    void work.then(() => outstanding.delete(work), () => outstanding.delete(work));

    return work;
  };

  const records = { ...rawRecords,
    read: (id: string) => bounded(tracked(id, rawRecords.read(id)), AbortSignal.timeout(dependencies.budgets?.observationMs ?? 5000)),
    replace: (...args: Parameters<ConditionalRecords['replace']>) => bounded(tracked(args[0], rawRecords.replace(...args)), AbortSignal.timeout(dependencies.budgets?.observationMs ?? 5000)),
    readCheckpoint: rawRecords.readCheckpoint.bind(rawRecords), writeCheckpoint: rawRecords.writeCheckpoint.bind(rawRecords),
    destroy: () => rawRecords.destroy(),
  };
  const authority = new AdmissionAuthority(records);
  const evidence = dependencies.evidence ?? new S3Client({ endpoint: profile.execution.storage.endpoint, region: 'auto', maxAttempts: 1,
    credentials: credentialProvider(credentials.evidence) });
  const active = new Map<string, { abort: AbortController; pending: Promise<void>; fact: HostFact }>();
  const unresolved = new Set<string>();
  const reserveMs = dependencies.budgets?.retentionMs ?? profile.execution.retentionReserveSeconds * 1000, bootstrapMs = 30000, skewMs = 5000;
  const observationMs = dependencies.budgets?.observationMs ?? 5000;
  const now = dependencies.now ?? Date.now;
  let closing = false;
  const actor = `local:${profile.hostId}`, policyDigest = digest(profile);
  const principal = { kind: 'local-host' as const, hostId: profile.hostId, repository: profile.execution.runtime.repository,
    workspace: profile.execution.workspace, policyDigest, sourceEffects: [profile.source.member] };

  const admissionGate = () => {
    if (closing) throw Error('Host closing');

    requireAdmissionBudget([credentials.authority.expiration, credentials.evidence.expiration], now(),
      bootstrapMs + profile.execution.timeoutSeconds * 1000 + reserveMs + skewMs);
  };

  const services = workflowServices(authority, {
    async principal() { return principal; },
    async catalog() { return [descriptor.parse({ id: 'development', title: 'Bounded local development', definition: profile.execution.definition,
      inputSchema: { type: 'object' }, outputSchema: { type: 'object' }, capabilities: ['agent-invocation'], effects: 'source-write', qualification: ['parent-qualified-storage-and-source-required'] })]; },
    async resolve(intent) {
      admissionGate();
      const input = developmentInput.parse(intent.input);

      if (intent.workflow !== 'development' || input.repos.length !== 1 || input.repos[0] !== profile.source.member) throw Error('Source/deployment denied');

      return { intent, runtime: profile.execution.runtime, definition: profile.execution.definition,
        sources: [{ repo: profile.source.member, repository: profile.source.repository, commit: profile.sourceCommit, base: profile.sourceCommit }],
        policies: { standaloneResult: 'receipt', onboardingStorage: 'configured-store', workflowPublication: 'explicit' } };
    },
    async dispatch(current) {
      if (closing) throw Error('Host closing; retained attempt requires reconciliation');

      const id = current.value.receipt.id, abort = new AbortController();
      // Client observation cancellation is NOT cancellation of an admitted intent.
      const signal = AbortSignal.any([lifetime.signal, abort.signal, AbortSignal.timeout(bootstrapMs + profile.execution.timeoutSeconds * 1000)]);
      const home = join(profile.home, id);
      const fact: HostFact = { stage: 'bootstrap', execution: 'not-started', retention: 'not-started', objects: 0, bytes: 0, observedAt: Date.now() };

      const observe = async (patch: Partial<HostFact>, budget: AbortSignal) => {
        Object.assign(fact, patch, { observedAt: Date.now() });
        await retainHostFact(authority, id, { ...fact }, budget);
      };

      const pending = (async () => {
        let executionFailure = false;

        try {
          await observe({}, AbortSignal.timeout(observationMs));
          await bounded(mkdir(home, { mode: 0o700 }), signal);
          const directory = join(home, 'source');
          const cleanEnv = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' };

          await exec('git', ['-c', 'core.hooksPath=/dev/null', 'clone', '--template=', '--no-hardlinks', '--no-checkout', '--no-tags', profile.directory, directory], { env: cleanEnv, signal, timeout: bootstrapMs });
          await exec('git', ['-c', 'core.hooksPath=/dev/null', '-C', directory, 'checkout', '--detach', profile.sourceCommit], { env: cleanEnv, signal, timeout: bootstrapMs });
          await observe({ stage: 'execution', execution: 'active' }, AbortSignal.timeout(observationMs));
          await (dependencies.run ?? runDevelopment)({ profile, authority, recovery: new RecoveryAuthority(authority, records),
            binding: { actor, hostId: profile.hostId, workspace: profile.execution.workspace, execution: id, runtime: profile.execution.runtime,
              provider: { repository: profile.execution.runtime.repository, runId: randomUUID(), attempt: 1, job: 'local-native' },
              occurrence: 'development', contextDigest: digest([current.value.digest, policyDigest]), environmentDigest: digest({ node: process.version, platform: process.platform }),
              deadline: Date.now() + profile.execution.timeoutSeconds * 1000 },
            checkout: profile.checkout, directory, home, networkEnv,
            remote: `https://github.com/${profile.source.repository}.git`, signal });
        } catch { executionFailure = true; unresolved.add(id); }

        const retention = AbortSignal.timeout(reserveMs);

        try {
          await observe({ stage: 'retention', execution: fact.execution === 'active' ? (executionFailure ? 'unknown' : 'settled') : 'not-started',
            retention: 'partial', ...(executionFailure ? { reason: 'Execution/bootstrap failed; inspect native authority' } : {}) }, retention);
          const manifest: { path: string; sha256: string; bytes: number; etag: string }[] = [];
          const plan = await bounded(nativeEvidencePlan(authority, id, home, retention), retention);

          const upload = async (path: string, body: Buffer) => {
            const key = `${profile.execution.storage.evidencePrefix}${id}/${path}`;
            const put = await bounded(evidence.send(new PutObjectCommand({ Bucket: profile.execution.storage.bucket, Key: key, Body: body, IfNoneMatch: '*' }), { abortSignal: retention }), retention);

            if (!put.ETag) throw Error('Missing retention receipt');

            const read = await bounded(evidence.send(new GetObjectCommand({ Bucket: profile.execution.storage.bucket, Key: key, IfMatch: put.ETag }), { abortSignal: retention }), retention);

            if (!read.Body || read.ContentLength !== body.length) throw Error('Evidence readback size mismatch');

            const chunks: Buffer[] = []; let readBytes = 0;
            const stream = read.Body as AsyncIterable<Uint8Array>;
            const reader = stream[Symbol.asyncIterator]();

            try {
              while (true) {
                const chunk = await bounded(reader.next(), retention);

                if (chunk.done) break;

                readBytes += chunk.value.byteLength;

                if (readBytes > body.length) throw Error('Evidence readback exceeded bound');

                chunks.push(Buffer.from(chunk.value));
              }
            } finally { if ('destroy' in read.Body) read.Body.destroy(); }

            const content = Buffer.concat(chunks);

            if (!content.equals(body)) throw Error('Evidence readback mismatch');

            return { path, sha256: bytesHash(body), bytes: body.length, etag: put.ETag };
          };

          for (const path of plan.paths) {
            try {
              const body = await readPrivateFile(home, path, retention, Infinity);

              manifest.push(await upload(path, body));
              await observe({ objects: fact.objects + 1, bytes: fact.bytes + body.length }, retention);
            } catch { plan.missing.push(`Retention missing/unknown: ${path}`); }
          }

          const complete = !executionFailure && plan.missing.length === 0;
          const body = Buffer.from(JSON.stringify({ version: 1, execution: id, complete, executionFailure, missing: plan.missing, validation: plan.validation, objects: manifest }));
          const receipt = await upload('manifest.json', body);

          if (!complete) unresolved.add(id);

          await observe({ stage: complete ? 'settled' : 'unresolved', retention: complete ? 'retained' : manifest.length ? 'partial' : 'unknown',
            manifest: receipt.sha256, manifestLocator: `${profile.execution.storage.evidencePrefix}${id}/manifest.json`, manifestVersion: receipt.etag,
            ...(!complete ? { reason: 'Native execution/evidence incomplete; inspect retained manifest' } : {}) }, retention);
        } catch {
          unresolved.add(id);

          try { await observe({ stage: 'unresolved', retention: fact.objects ? 'partial' : 'unknown', reason: 'Evidence retention incomplete or unknown' }, AbortSignal.timeout(observationMs)); }
          catch { /* report unresolved; absence is never projected as clean */ }
        }
      })();

      active.set(id, { abort, pending, fact });
      void pending.then(() => active.delete(id), () => { unresolved.add(id); active.delete(id); });
    },
    async evidence(current) { return { prefix: `${profile.execution.storage.evidencePrefix}${current.value.receipt.id}/`,
      observation: evidenceObservation(current.value), state: current.value.receipt.state }; },
  });
  const handler = await createWorkflowMcpHandler(async (callId, signal) => ({ actor, callId,
    signal: AbortSignal.any([signal, lifetime.signal]), services, async authorize(tool) {
      if (closing) throw Error('Host closing');

      if (tool === 'workflow_run') admissionGate();
    } }), ['workflow_list', 'workflow_describe', 'workflow_validate', 'workflow_run', 'workflow_status', 'workflow_evidence'],
    request => { const supplied = Buffer.from(request.headers.get('authorization') ?? ''), expected = Buffer.from(`Bearer ${token}`);

      return !closing && supplied.length === expected.length && timingSafeEqual(supplied, expected); });
  let closeResult: Promise<{ unresolved: string[]; undrained: string[]; transport: Awaited<ReturnType<typeof handler.dispose>>; restartReconciliation: 'not-performed' }> | undefined;

  return { fetch: (...args: Parameters<typeof handler.fetch>) => handler.fetch(...args), close() {
    return closeResult ??= (async () => {
    closing = true;
    const snapshot = [...active.entries()];

    for (const [, row] of snapshot) row.abort.abort(Error('Local host shutdown'));

    try { await bounded(Promise.allSettled(snapshot.map(([, row]) => row.pending)), AbortSignal.timeout(reserveMs)); }
    catch {
      const stopBudget = AbortSignal.timeout(dependencies.budgets?.shutdownMs ?? 1000);

      await Promise.allSettled([...active].map(async ([id, row]) => {
        unresolved.add(id);

        try { await retainHostFact(authority, id, { ...row.fact, stage: 'unresolved', execution: 'unknown', retention: row.fact.objects ? 'partial' : 'unknown',
          observedAt: Date.now(), reason: 'Shutdown deadline; underlying activity not proven drained' }, stopBudget); }
        catch { /* authority unavailable remains explicit unresolved */ }
      }));
    }

    const transport = await handler.dispose();

    lifetime.abort(); evidence.destroy(); records.destroy();

    return { unresolved: [...unresolved], undrained: [...new Set([...active.keys(), ...outstanding.values()])], transport, restartReconciliation: 'not-performed' as const };
    })();
  } };
}
