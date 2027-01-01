export type ToolIdentity = 'submit_author' | 'submit_auditor' | 'read' | 'unknown';
export type Stage = 'admitted' | 'native-session' | 'RUN_STARTED' | 'RUN_FINISHED' | 'RUN_ERROR' | 'TOOL_CALL_START'
  | 'bridge-execute' | 'typed-tool-receipt' | 'reject-schema' | 'reject-operation' | 'reject-session'
  | 'reject-role-tool' | 'reject-duplicate' | 'reject-phase' | 'reject-marker' | 'completed' | 'failed'
  | 'permission-allow' | 'permission-deny' | ToolResultStage;
export type ToolResultStage = 'tool-result-success' | 'tool-result-error' | 'tool-result-interrupted' | 'tool-result-indeterminate';

/** Exact installed synthesized marker; never parse, return or retain payloads.
 * A native output equal to this marker is conservatively treated as interrupted. */
export function toolResultStage(state: unknown, content: unknown): ToolResultStage {
  if (state === 'output-error') return 'tool-result-error';

  if (content === '{"status":"interrupted"}') return 'tool-result-interrupted';

  if (state !== undefined) return 'tool-result-indeterminate';

  return 'tool-result-success';
}

/** No substring matching: arbitrary native/model strings collapse to unknown. */
export function toolIdentity(value: unknown): ToolIdentity {
  switch (value) {
    case 'submit_author': case 'tanstack_submit_author': case 'tanstack.submit_author': return 'submit_author';
    case 'submit_auditor': case 'tanstack_submit_auditor': case 'tanstack.submit_auditor': return 'submit_auditor';
    case 'read': return 'read';
    default: return 'unknown';
  }
}

export type ProbeStage = 'session-start' | 'session-ready' | 'session-failed' | 'permission-denied'
  | import('./control-probe.js').ControlStage
  | import('./opencode-control-diagnostic.js').OpencodeControlStage
  | import('./opencode-causal.js').CausalLabel
  | 'tool-observed' | 'prompt-start' | 'prompt-completed' | 'prompt-failed' | 'cancel-start' | 'dispose' | 'supervisor-failed';
export type ProbeDiagnostic = { stage: ProbeStage; tool?: ToolIdentity; failure?: import('./probe-diagnostic.js').ProbeFailure };
