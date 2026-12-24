import { workerDispatcher } from './worker-operations.ts';
import { workerSkillResolver } from './worker-skills.ts';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { launchNativeEngine } from './native-engine-launch.ts';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AdmissionAuthority, digest } from '../../workflow-tools/src/admission.ts';
import { RecoveryAuthority } from '../../workflow-tools/src/recovery.ts';
import { AgentInvocationService } from '../../workflow-tools/src/agent-invocation.ts';
import { runnerAdmission, type RunnerBinding } from '../../workflow-tools/src/workflow-services.ts';
import { pinnedResources } from './workflow-profile.ts';
import { piAgentTurnHost, serveAgentInvocation } from './agent-invocation.ts';
import { DevelopmentMechanics } from './development-mechanics.ts';
import type { DevelopmentProfile } from './local-profile.ts';

const exec = promisify(execFile);

export async function runDevelopment(options: { profile: DevelopmentProfile; authority: AdmissionAuthority; recovery: RecoveryAuthority;
  binding: RunnerBinding; checkout: string; directory: string; home: string; remote: string; signal: AbortSignal; networkEnv?: NodeJS.ProcessEnv;
  push?: (candidate: string) => Promise<void> }) {
  const { profile, authority, recovery, binding, home } = options;

  if (digest(profile.execution.runtime) !== digest(binding.runtime) || profile.execution.workspace !== binding.workspace || profile.execution.github?.installationId !== binding.installationId) throw Error('Profile binding mismatch');

  const retained = await authority.records.read(binding.execution);

  if (!retained || retained.value.launch?.policyDigest !== digest(profile) || digest(retained.value.receipt.resolved.definition) !== digest(profile.execution.definition)) throw Error('Definition mismatch');

  const git = (args: string[]) => exec('git', ['-C', options.checkout, ...args], { maxBuffer: 1000000 });

  if ((await git(['rev-parse', 'HEAD'])).stdout.trim() !== binding.runtime.commit || (await git(['status', '--porcelain', '--untracked-files=no'])).stdout.trim()) throw Error('Runtime checkout must be exact and tracked-clean');

  // Keep receipt below the atomic record envelope even with bounded check output.
  if (profile.execution.retentionReserveSeconds >= profile.execution.timeoutSeconds) throw Error('Invalid retention budget');

  const runner = runnerAdmission(authority, binding), claim = await runner.claim();

  if (!claim.admitted) return claim.current.value.receipt;

  let stopped = true; // No owned activity exists until the callback starts.

  try { return await runner.start(async owner => {
    stopped = false;
    const cleanup: (() => Promise<void>)[] = [];

    try {
    const signal = AbortSignal.any([options.signal, AbortSignal.timeout(Math.max(1, binding.deadline - Date.now()))]);

    const active = async () => { signal.throwIfAborted(); await recovery.assertActive(binding.execution, owner, 1); };

    await mkdir(home, { recursive: true, mode: 0o700 });
    const mechanics = new DevelopmentMechanics({ ...options, execution: binding.execution, signal, active });

        await mechanics.initialize();
    const resource = pinnedResources(options.checkout, profile.execution);
    const skillResources = new Map(await Promise.all(profile.execution.resources.map(async ref => [ref, await resource(retained, ref)] as const)));
    const resolveSkills = workerSkillResolver({ roots: [{ id: profile.source.member, directory: options.directory }], resources: skillResources });
    const host = piAgentTurnHost({ skills: (policy, directory) => resolveSkills(JSON.parse(policy!.text).role, directory), root: join(home, 'native'), outputBytes: 1000000, resource,
      async tools(policy) {
        if (!policy) throw Error('Immutable policy required');

        const role = z.strictObject({ role: z.enum(['implementer', 'reviewer']), allowed: z.array(z.enum(['list', 'read', 'write'])) }).parse(JSON.parse(policy.text));

        if (role.role === 'reviewer' && role.allowed.includes('write')) throw Error('Reviewer writes forbidden');

        return workerDispatcher(role.allowed, { async call(call) { return mechanics.worker(role.role, call); } });
      } });
    const bridge = await serveAgentInvocation(join(home, 'invoke.sock'), new AgentInvocationService(authority, recovery, host),
      { actor: binding.actor, execution: binding.execution, owner, fence: 1, signal }, async tool => { if (tool !== 'agent_invoke') throw Error('Parent tool denied');

            await active(); });

    cleanup.push(async () => { await bridge.quiesce(); await bridge.close(); });
    const token = randomBytes(32).toString('hex'), socket = join(home, 'mechanics.sock');
    const mechanicsPending = new Set<Promise<unknown>>();
    const server = createServer(async (req, res) => {
      let settle!: () => void;
      const pending = new Promise<void>(ok => settle = ok);

          mechanicsPending.add(pending);

      try {
        if (req.headers.authorization !== `Bearer ${token}`) throw Error('Unauthorized mechanics');

        let text = '';

            for await (const part of req) { text += part;

              if (Buffer.byteLength(text) > 10000) throw Error('Bound exceeded'); }

        const input = z.strictObject({ operation: z.string(), args: z.record(z.string(), z.unknown()) }).parse(JSON.parse(text));
        const value = await mechanics.operation(input.operation, input.args);

            res.writeHead(200); res.end(JSON.stringify(value));
      } catch (error) { res.writeHead(409); res.end(String(error)); }
      finally { settle(); mechanicsPending.delete(pending); }
    });

    await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(socket, ok); });
    cleanup.push(async () => { await Promise.allSettled(mechanicsPending); server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok())); });
    const cli = resolve(options.checkout, 'toolchains/spec-kit/.venv/bin/specify');
    const bridgeDiagnostics = join(home, 'bridge-diagnostics');

        await mkdir(bridgeDiagnostics, { recursive: true, mode: 0o700 });
    const env: NodeJS.ProcessEnv = { WORKFLOW_BRIDGE_DIAGNOSTICS: bridgeDiagnostics, PATH: process.env.PATH, HOME: home, LANG: 'C.UTF-8', WORKFLOW_TOOL_SOCKET: bridge.socket, WORKFLOW_TOOL_TOKEN: bridge.token,
      DEVELOPMENT_SOCKET: socket, DEVELOPMENT_TOKEN: token, DEVELOPMENT_HELPER: join(options.checkout, 'agent-workflows/development/helper.ts') };
    // Inference credentials are restricted to trusted invocation host, never native shell/check env.
      const project = join(home, 'engine');

        await mkdir(project, { mode: 0o700 });
      await mkdir(join(project, '.specify/workflows'), { recursive: true, mode: 0o700 });
      await exec(cli, ['workflow', 'add', join(options.checkout, 'packages/workflow-runtime/resources/spec-kit/agent-invocation'), '--dev'], { cwd: project, env });
      const graph = (await git(['show', `${binding.runtime.commit}:${profile.execution.definition.path}`])).stdout;
      const graphFile = join(project, 'workflow.yml');

        await writeFile(graphFile, graph, { mode: 0o600 });
      const { code, stdout, runId } = await launchNativeEngine({ authority, execution: binding.execution, owner, fence: 1, project, cli, graph: graphFile,
        env, inputs: { execution: binding.execution, model: profile.model }, signal, active, cancel: reason => bridge.cancel(reason) });

      await bridge.quiesce();
      const history = JSON.parse(stdout);

      if (history.run_id !== runId) throw Error('Native run identity mismatch');

      await active();
      const checkpoint = JSON.parse(await readFile(join(project, '.specify/workflows/runs', runId, 'state.json'), 'utf8'));

      if (checkpoint.run_id !== runId || checkpoint.inputs?.execution !== binding.execution
        || checkpoint.status !== 'completed' || checkpoint.workflow_id !== 'development') throw Error('Native final checkpoint incomplete or foreign');

      if (!Array.isArray(history.workflow_scopes) || !history.workflow_scopes.some((scope: any) => scope.workflow_id === 'agent-invocation' && scope.status === 'completed')) throw Error('Missing native child scopes');

      const current = (await authority.records.read(binding.execution))!;
      const facts = current.value.receipt.result ?? {}, delivery = facts.delivery as any, check = facts.check as any, review = facts.review as any;

      if (code !== 0 || history.status !== 'completed' || !delivery || delivery.state !== 'delivered'
        || check?.candidate !== delivery.candidate || !check.passed || review?.candidate !== delivery.candidate || !review.approved) throw Error('Native/check/review/delivery evidence incomplete');

      // Inspect real session files/prefix identities, not worker booleans.
      const reviewer = mechanics.state.reviewer.slice(8), implementer = mechanics.state.implementer.slice(8);

      if (!reviewer || !implementer || reviewer === implementer) throw Error('Independent native sessions required');

      for (const origin of [reviewer, implementer]) {
        const row = (await authority.records.read(origin))!, head = row.value.session!;

        await host.prior(origin, head);
      }

      return (await authority.update(current, { receipt: { ...current.value.receipt, state: 'completed', result: { ...facts, native: { status: history.status, runId: history.run_id, checkpointDigest: digest(checkpoint), independentSessions: [implementer, reviewer] } } } })).value.receipt;
    } finally {
      // The bridge drains agents before mechanics drains effect persistence.
      // A cleanup failure is uncertainty, never evidence that work stopped.
      for (const close of cleanup) await close();
      stopped = true;
    }
  }); } catch (error) {
    if (stopped) await runner.stopped(options.signal.aborted ? 'canceled' : 'failed',
      options.signal.aborted ? 'runner-canceled-after-drain' : 'runner-failed-after-drain');

    throw error;
  }
}
