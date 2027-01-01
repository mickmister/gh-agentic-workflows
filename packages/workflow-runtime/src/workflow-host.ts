import { workerSkillResolver } from './worker-skills.ts';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AdmissionAuthority, digest } from '../../workflow-tools/src/admission.ts';
import { RecoveryAuthority } from '../../workflow-tools/src/recovery.ts';
import { AgentInvocationService } from '../../workflow-tools/src/agent-invocation.ts';
import { runnerAdmission, type RunnerBinding } from '../../workflow-tools/src/workflow-services.ts';
import { piAgentTurnHost, serveAgentInvocation } from './agent-invocation.ts';
import { pinnedResources, type WorkflowProfile } from './workflow-profile.ts';
import type { ToolCall } from './tools.ts';

/** Thin trusted composition, not a graph scheduler. The native engine callback
 * owns graph installation/execution and must return exact acceptance facts. */
export async function runWorkflowHost(options: {
  authority: AdmissionAuthority; recovery: RecoveryAuthority; profile: WorkflowProfile;
  binding: RunnerBinding; checkout: string; home: string; signal: AbortSignal;
  sourceRoots?: { id: string; directory: string }[];
  tools(policy: Parameters<Parameters<typeof piAgentTurnHost>[0]['tools']>[0]): Promise<{ call(call: ToolCall, signal: AbortSignal): Promise<unknown> }>;
  native(input: { socket: string; token: string; deadline: number; home: string; signal: AbortSignal }): Promise<{
    nativeCompleted: boolean; checksPassed: boolean; reviewedCandidate: string; deliveredCandidate: string; evidenceRetained: boolean;
  }>;
}) {
  const { authority, recovery, binding, profile } = options;
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(Math.max(1, binding.deadline - Date.now()))]);

  if (digest(profile.runtime) !== digest(binding.runtime) || profile.workspace !== binding.workspace
    || profile.github?.installationId !== binding.installationId) throw new Error('Trusted profile binding mismatch');

  signal.throwIfAborted();
  const admission = runnerAdmission(authority, binding);
  const claim = await admission.claim();

  if (!claim.admitted) return claim.current.value.receipt;

  return admission.start(async owner => {
    await mkdir(options.home, { recursive: true, mode: 0o700 });
    const resource = pinnedResources(options.checkout, profile);
    const parent = (await authority.records.read(binding.execution))!;
    const resources = new Map(await Promise.all(profile.resources.map(async ref => [ref, await resource(parent, ref)] as const)));
    const resolveSkills = workerSkillResolver({ roots: options.sourceRoots ?? [], resources });
    const service = new AgentInvocationService(authority, recovery, piAgentTurnHost({ skills: (policy, directory) => resolveSkills(policy ? JSON.parse(policy.text).role : '', directory), root: join(options.home, 'native'), outputBytes: 2000000,
      resource: pinnedResources(options.checkout, profile), tools: policy => options.tools(policy) }));
    const bridge = await serveAgentInvocation(join(options.home, 'invocation.sock'), service,
      { actor: binding.actor, execution: binding.execution, owner, fence: 1, signal }, async tool => {
        if (tool !== 'agent_invoke') throw new Error('Native parent capability denied');

        await recovery.assertActive(binding.execution, owner, 1);
      });
    const cancel = () => bridge.cancel(signal.reason);

    signal.addEventListener('abort', cancel, { once: true });

    try {
      signal.throwIfAborted();
      const result = await options.native({ socket: bridge.socket, token: bridge.token, deadline: binding.deadline, home: options.home, signal });

      signal.throwIfAborted();
      await writeFile(join(options.home, 'status.json'), JSON.stringify(result), { mode: 0o600 });

      // A green process is not candidate acceptance or delivery truth.
      if (!result.nativeCompleted || !result.checksPassed || !result.evidenceRetained || !/^[a-f0-9]{40}$/.test(result.reviewedCandidate)
        || result.reviewedCandidate !== result.deliveredCandidate) throw new Error('Native/check/review/delivery/evidence barrier incomplete');

      const current = await recovery.assertActive(binding.execution, owner, 1);

      return (await authority.update(current, { receipt: { ...current.value.receipt, state: 'completed', result } })).value.receipt;
    } finally { signal.removeEventListener('abort', cancel); await bridge.close(); }
    // Failures deliberately leave owned/uncertain admission. A fresh Actions
    // process must not manufacture a failed engine state or take over the owner.
  });
}
