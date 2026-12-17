// Separate remote adapter for the existing native graph/agent mechanics. No
// WorkflowProfile or local runner admission; remote CAS owns all parent effects.
import { NativeFailure, retainNativeFailure } from './native-failure.ts';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { validateManagedGraph } from '../../workflow-tools/src/managed-graph.ts';
import { AdmissionAuthority, digest, decodeRecord, encodeRecord, type ConditionalRecords, type Admission } from '../../workflow-tools/src/admission.ts';
import { RecoveryAuthority } from '../../workflow-tools/src/recovery.ts';
import { AgentInvocationService, type AgentTurnHost } from '../../workflow-tools/src/agent-invocation.ts';
import type { RemoteRecord } from '../../workflow-tools/src/remote-contract.ts';
import { piAgentTurnHost, serveAgentInvocation } from './agent-invocation.ts';
import { GitSubmissionMechanics, type GitMember } from './git-submission.ts';
import { launchNativeEngine } from './native-engine-launch.ts';
import type { RemoteS3Records } from './remote-records.ts';
import type { RemoteRunnerClaim } from './remote-receiver.ts';
const exec = promisify(execFile);
/** Private native child journal is not a second remote record or dispatch grant.
 * It retains the existing strict agent-session protocol under one admitted run. */
export class RemoteNativeRecords implements ConditionalRecords {
  readonly store: RemoteS3Records; readonly execution: string; readonly active: () => Promise<void>;
  constructor(store: RemoteS3Records, execution: string, active: () => Promise<void>) { this.store = store; this.execution = execution; this.active = active; }
  async key(id: string) {
    if (!/^[a-f0-9]{64}$/.test(id) || !/^[a-f0-9]{64}$/.test(this.execution)) throw Error('Invalid native journal identity');
    return `${await this.store.namespace()}native/${this.execution}/${id}.json`;
  }
  async read(id: string) {
    const row = await this.store.get(await this.key(id));
    return row ? { value: decodeRecord(row.text), version: row.version } : null;
  }
  async replace(id: string, expected: string | null, value: Admission) {
    await this.active();
    if (value.receipt.id !== id) throw Error('Foreign native journal identity');
    const body = encodeRecord(value), version = await this.store.put(await this.key(id), body, expected);
    return version ? { value: decodeRecord(body), version } : null;
  }
}
export async function runRemoteDevelopment(options: {
  record: RemoteRecord; claim: RemoteRunnerClaim; records: ConditionalRecords;
  runtime: string; source: string; home: string; remote: string; signal: AbortSignal;
  resource: AgentTurnHost['resource']; graph: string; active(): Promise<void>; networkEnv?: NodeJS.ProcessEnv;
  push?: (candidate: string) => Promise<void>;
  members?: GitMember[]; pushMember?: (member: GitMember, tip: string) => Promise<void>;
}) {
  const { record, claim, home, signal } = options, spec = record.specification, settings = spec.execution;
  if (!settings) throw Error('Remote native settings required');
  const readOnly = settings.adapter === 'native-read';
  if (!readOnly && !options.members) throw Error('Remote Git development requires per-member commit submission mechanics');
  if (readOnly) validateManagedGraph(options.graph, spec.intent.workflow, 'native-read', spec.resources.map(pin => pin.path));
  if (!readOnly && spec.intent.workflow !== 'development') throw Error('Development adapter requires development contract');
  const source = settings.sources[0] ?? { member: 'none', repository: 'none/none', branch: 'none', check: ['false'] }, retainedSource = spec.resolved.sources[0];
  if (!readOnly && (source.member !== retainedSource.repo || source.repository !== retainedSource.repository)) throw Error('Native source settings mismatch');
  await options.active();
  const authority = new AdmissionAuthority(options.records);
  const resolved = { ...spec.resolved, intent: { ...spec.intent, key: record.id } };
  const admitted = await authority.admit(record.actor, { id: 'native-parent', workspace: spec.intent.workspace, state: 'running', resolved });
  if (!admitted.created) throw Error('Native parent already exists; no automatic restart');
  const execution = admitted.current.value.receipt.id;
  await authority.update(admitted.current, { phase: 'acknowledged', recovery: { owner: claim.owner, fence: 1, continuations: 0,
    occurrence: record.id, contextDigest: claim.contextDigest, environmentDigest: digest(settings), deadline: claim.deadline, observedAt: Date.now(), state: 'active' } });
  const recovery = new RecoveryAuthority(authority, { async readCheckpoint() { throw Error('Remote checkpoint resume is not admitted'); }, async writeCheckpoint() { throw Error('Remote checkpoint resume is not admitted'); } });
  const active = async () => { signal.throwIfAborted(); await options.active(); await recovery.assertActive(execution, claim.owner, 1); };
  await mkdir(home, { recursive: true, mode: 0o700 });
  // Only source mechanics need this subset; no profile storage/runtime singleton.
  const common = { profile: { source: { ...source, effects: ['read', 'edit', 'check', 'publish'] as ('read' | 'edit' | 'check' | 'publish')[] } },
    authority, execution, directory: options.source, home, remote: options.remote, signal, active, networkEnv: options.networkEnv, push: options.push };
  const mechanics = new GitSubmissionMechanics({ ...common, members: options.members ?? [], pushMember: options.pushMember });
  if (!readOnly) await mechanics.initialize();
  const observedOrigins = new Set<string>();
  const host = piAgentTurnHost({ root: join(home, 'native'), outputBytes: 1000000, resource: options.resource,
    async tools(policy) {
      if (!policy) throw Error('Immutable policy required');
      if (readOnly) {
        const ceiling = z.strictObject({ role: z.literal('reader'), allowed: z.array(z.never()).max(0) }).parse(JSON.parse(policy.text));
        return { async call() { throw Error(`Native ${ceiling.role} has no task effects`); } };
      }
      const role = z.strictObject({ role: z.enum(['implementer', 'reviewer']), allowed: z.array(z.enum(['list', 'read', 'write', 'git-status', 'git-commit', 'git-submit', 'git-history', 'git-log', 'git-show', 'git-diff'])) }).parse(JSON.parse(policy.text));
      if (role.role === 'reviewer' && role.allowed.some(op => ['write', 'git-commit', 'git-submit'].includes(op))) throw Error('Reviewer writes forbidden');
      return { async call(call) { if (!role.allowed.includes(call.args.operation as never)) throw Error('Policy denied'); return mechanics.worker(role.role, call); } };
    } });
  const originalRun = host.run.bind(host);
  host.run = async input => { observedOrigins.add(input.origin); return originalRun(input); };
  const bridge = await serveAgentInvocation(join(home, 'invoke.sock'), new AgentInvocationService(authority, recovery, host),
    { actor: record.actor, execution, owner: claim.owner, fence: 1, signal }, async tool => { if (tool !== 'agent_invoke') throw Error('Parent tool denied'); await active(); });
  const token = randomBytes(32).toString('hex'), socket = join(home, 'mechanics.sock');
  const pending = new Set<Promise<void>>();
  const server = createServer(async (req, res) => {
    let settle!: () => void; const work = new Promise<void>(ok => { settle = ok; }); pending.add(work);
    try {
      if (req.headers.authorization !== `Bearer ${token}`) throw Error('Unauthorized mechanics');
      let text = ''; for await (const part of req) { text += part; if (Buffer.byteLength(text) > 10000) throw Error('Mechanics bound exceeded'); }
      const input = z.strictObject({ operation: z.string(), args: z.record(z.string(), z.unknown()) }).parse(JSON.parse(text));
      const value = await mechanics.operation(input.operation, input.args); res.writeHead(200); res.end(JSON.stringify(value));
    } catch { res.writeHead(409); res.end('Remote mechanics denied or failed'); }
    finally { settle(); pending.delete(work); }
  });
  let primary: unknown;
  try {
    await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(socket, ok); });
    const cli = join(options.runtime, 'toolchains/spec-kit/.venv/bin/specify');
    const bridgeDiagnostics = join(home, 'bridge-diagnostics'); await mkdir(bridgeDiagnostics, { recursive: true, mode: 0o700 });
    const env: NodeJS.ProcessEnv = { WORKFLOW_BRIDGE_DIAGNOSTICS: bridgeDiagnostics, PATH: process.env.PATH, HOME: home, LANG: 'C.UTF-8', WORKFLOW_TOOL_SOCKET: bridge.socket, WORKFLOW_TOOL_TOKEN: bridge.token,
      DEVELOPMENT_SOCKET: socket, DEVELOPMENT_TOKEN: token, DEVELOPMENT_HELPER: join(options.runtime, 'agent-workflows/development/helper.ts') };
    const project = join(home, 'engine'); await mkdir(join(project, '.specify/workflows'), { recursive: true, mode: 0o700 });
    await exec(cli, ['workflow', 'add', join(options.runtime, 'packages/workflow-runtime/resources/spec-kit/agent-invocation'), '--dev'], { cwd: project, env });
    const graph = join(project, 'workflow.yml'); await writeFile(graph, options.graph, { mode: 0o600 });
    const result = await launchNativeEngine({ authority, execution, owner: claim.owner, fence: 1, project, cli, graph, env,
      inputs: { ...spec.intent.input, execution, model: settings.model }, signal, active, cancel: reason => bridge.cancel(reason) });
    await bridge.quiesce(); await active();
    const history = JSON.parse(result.stdout), checkpoint = JSON.parse(await readFile(join(project, '.specify/workflows/runs', result.runId, 'state.json'), 'utf8'));
    const current = (await authority.records.read(execution))!, facts = current.value.receipt.result ?? {};
    if (readOnly) {
      if (result.code !== 0 || history.run_id !== result.runId || history.status !== 'completed' || checkpoint.run_id !== result.runId
        || checkpoint.inputs?.execution !== execution || checkpoint.workflow_id !== spec.intent.workflow || checkpoint.status !== 'completed') throw Error('Native managed graph evidence incomplete');
      const origins = [...observedOrigins];
      if (!origins.length) throw Error('Managed graph must invoke a native agent');
      for (const origin of origins) { const row = (await authority.records.read(origin))!; await host.prior(origin, row.value.session!); }
      const parent = (await authority.records.read(execution))!;
      return { ...parent.value.receipt.result, nativeCompletion: true, independentEvidenceVerified: true, deliveryVerified: true,
        sourceEffects: 'none', native: { execution, runId: result.runId, checkpointDigest: digest(checkpoint), independentSessions: origins } };
    }
    const delivery = facts.delivery as Record<string, unknown> | undefined, check = facts.check as Record<string, unknown> | undefined, review = facts.review as Record<string, unknown> | undefined;
    if (result.code !== 0 || history.run_id !== result.runId || history.status !== 'completed' || checkpoint.run_id !== result.runId
      || checkpoint.inputs?.execution !== execution || checkpoint.workflow_id !== 'development' || checkpoint.status !== 'completed'
      || delivery?.state !== 'delivered' || check?.passed !== true || review?.approved !== true
      || (options.members ? check?.bundle !== delivery.bundle || review?.bundle !== delivery.bundle
        : check?.candidate !== delivery.candidate || review?.candidate !== delivery.candidate)) throw Error('Native/check/review/delivery evidence incomplete');
    const origins = [mechanics.state.implementer.slice(8), mechanics.state.reviewer.slice(8)];
    if (!origins[0] || !origins[1] || origins[0] === origins[1]) throw Error('Independent native sessions required');
    for (const origin of origins) { const row = (await authority.records.read(origin))!; await host.prior(origin, row.value.session!); }
    return { ...facts, nativeCompletion: true, independentEvidenceVerified: true, deliveryVerified: true,
      native: { execution, runId: result.runId, checkpointDigest: digest(checkpoint), independentSessions: origins } };
  } catch (error) { primary = error; throw error; }
  finally {
    const cleanup: unknown[] = [];
    try { await bridge.quiesce(); } catch (error) { cleanup.push(error); }
    try { await bridge.close(); } catch (error) { cleanup.push(error); }
    await Promise.allSettled(pending);
    server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok()));
    if (primary || cleanup.length) {
      const dir = join(home, 'native', execution); await mkdir(dir, { recursive: true, mode: 0o700 });
      // oxlint-disable-next-line no-unsafe-finally -- preserve primary failure privately, never publish cleanup/provider prose.
      throw await retainNativeFailure(dir, execution, primary ?? new NativeFailure('cleanup'), cleanup);
    }
  }
}
