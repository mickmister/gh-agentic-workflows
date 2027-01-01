import { isDeepStrictEqual } from 'node:util';
import { opencodeText } from '@tanstack/ai-opencode';
import { createPreviewAgents, previewRoles, type SdkQuery } from './preview.js';
import { changesSchema, workSchema, type Changes } from '../local-runner/develop/contracts.js';
import { z } from 'zod';

export const implementContractSchema = z.strictObject({ work: workSchema, task: z.string().min(1), round: z.literal(1), changes: changesSchema });
export type ImplementContract = z.infer<typeof implementContractSchema>;

export const implementSession = 'b78294a1-2072-4a2e-9887-d18692d8e085';
export const implementRun = 'offline-implementation-canary';
export const implementTask = 'Submit only the fixed synthetic Changes envelope supplied by the offline fixture. Do not edit files or run commands. Synthetic identifiers are not Git delivery.';
export const implementReply = 'PREVIEW_IMPLEMENT_OFFLINE_OK';

export function implementWork(cwd: string, contract?: ImplementContract) {
  if (contract) return contract.work;

  return { runId: implementRun, cwd, repo: 'synthetic-offline-repository', base: '1'.repeat(40) };
}

export function implementEnvelope(contract?: ImplementContract) {
  if (contract) return { runId: contract.work.runId, operationId: JSON.stringify([contract.work.runId, 'implementer', 1]), role: 'implementer',
    sessionId: implementSession, tool: 'submit_implementation', candidate: null, result: contract.changes };

  return { runId: implementRun, operationId: JSON.stringify([implementRun, 'implementer', 0]), role: 'implementer',
    sessionId: implementSession, tool: 'submit_implementation', candidate: null,
    result: { taskId: implementRun, changes: [{ repo: 'synthetic-offline-repository', base: '1'.repeat(40), commits: ['2'.repeat(40)] }] } };
}

export function implementPrompt(cwd: string, contract?: ImplementContract) {
  const { result: _, ...binding } = implementEnvelope(contract);

  return `${previewRoles.implementer.instructions}\nTrusted admission: ${JSON.stringify(binding)}\nTask input: ${JSON.stringify({ work: implementWork(cwd, contract), task: contract?.task ?? implementTask, round: contract?.round ?? 0, feedback: '' })}`;
}

export type ImplementStages = { sessionObserved: boolean; terminalSuccess: boolean; changesExact: boolean; qualified: boolean };

/** Requires an explicit capability. Only the guarded native entry binds the real SDK. */
export async function runImplementTurn(cwd: string, sdkQuery: SdkQuery, contract?: ImplementContract, submitted?: (changes: Changes) => void, resume = false): Promise<ImplementStages> {
  // Runtime callers may omit a required TypeScript argument. Reject before reading
  // the environment, creating agents, or selecting any execution capability.
  if (typeof sdkQuery !== 'function') throw Error('Explicit implementation query required');

  const stages: ImplementStages = { sessionObserved: false, terminalSuccess: false, changesExact: false, qualified: false };
  const env = Object.fromEntries(['PATH', 'HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'TMPDIR', 'LANG',
    'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy',
    'NO_PROXY', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'CURL_CA_BUNDLE', 'CLAUDE_CONFIG_DIR',
    'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'].flatMap(key => process.env[key] === undefined ? [] : [[key, process.env[key]!]]));
  let assistantObserved = false;
  let userObserved = false;
  const agents = createPreviewAgents({ isolation: 'established', cwd,
    implementer: { sessionId: implementSession, start: resume ? 'existing' : 'new', model: 'claude-sonnet-4-6',
      options: { pathToClaudeCodeExecutable: '/opt/claude/claude', env, tools: [], allowedTools: [], settingSources: [],
        systemPrompt: 'Respond only to the fixed offline test.', extraArgs: { bare: null, 'strict-mcp-config': null },
        canUseTool: async (name, input) => name === 'mcp__preview__submit_implementation' && isDeepStrictEqual(input, implementEnvelope(contract))
          ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'Offline fixture denies other tools' } },
      async *query(input) {
        for await (const raw of sdkQuery(input)) {
          const item = raw as { type?: string; subtype?: string; session_id?: string; parent_tool_use_id?: unknown; is_error?: boolean; result?: string };

          // A matching init/result cannot override contradictory execution actors.
          // Keep this qualification specific to the explicit resumed lane.
          if (resume && ((item.session_id !== undefined && item.session_id !== implementSession) ||
            ((item.type === 'assistant' || item.type === 'user') &&
              (item.session_id !== implementSession || item.parent_tool_use_id !== null)))) throw Error('Resumed SDK provenance rejected');

          if (item.type === 'assistant') assistantObserved = true;

          if (item.type === 'user') userObserved = true;

          if (item.type === 'system' && item.subtype === 'init' && item.session_id === implementSession) stages.sessionObserved = true;

          if (item.type === 'result' && item.subtype === 'success' && item.is_error === false && item.session_id === implementSession && item.result === implementReply) stages.terminalSuccess = true;

          yield raw;
        }
      } },
    // Admission requires a reviewer binding, but this lane never opens or runs it.
    reviewer: { sessionId: 'unused-offline-review', model: 'unused', adapter: opencodeText('unused', { directory: cwd }),
      host: { async open(): Promise<never> { throw Error('Reviewer forbidden in implementer fixture'); } } },
    interviews: { implementerSessionId: 'd3056222-f0a0-4390-ab09-fb4b03980b10', implementerStart: 'new', reviewerSessionId: 'unused-offline-interview' } });

  try {
    const changes = await agents.implement({ work: implementWork(cwd, contract), task: contract?.task ?? implementTask, round: contract?.round ?? 0, feedback: '' }, new AbortController().signal);

    stages.changesExact = JSON.stringify(changes) === JSON.stringify(implementEnvelope(contract).result);
    stages.qualified = stages.sessionObserved && stages.terminalSuccess && stages.changesExact && (!resume || (assistantObserved && userObserved));

    if (stages.qualified) submitted?.(changes);
  } catch { /* Never return native exception payloads. */ }

  return stages;
}
