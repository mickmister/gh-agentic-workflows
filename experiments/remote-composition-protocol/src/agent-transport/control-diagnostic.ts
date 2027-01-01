/** Fixed labels only. Never derive diagnostics from native text or exception messages. */
export const controlDiagnosticStages = [
  'control-reject-invalidated', 'control-reject-admission', 'control-reject-malformed',
  'control-reject-after-terminal', 'control-reject-repeat-init', 'control-reject-init-shape',
  'control-reject-session', 'control-reject-subagent', 'control-reject-uuid',
  'control-reject-message-shape', 'control-reject-block-shape', 'control-reject-call-identity',
  'control-reject-ack-call', 'control-reject-result-identity', 'control-reject-result-order',
  'control-reject-result-error', 'control-reject-response-shape', 'control-reject-response-content',
  'control-reject-late-result', 'control-reject-terminal-shape', 'control-reject-terminal-kind',
  'control-reject-missing-host', 'control-reject-missing-call', 'control-reject-missing-result',
  'control-reject-final', 'control-reject-host-ack',
  'control-host-dispatch', 'control-host-tool-failed', 'control-permission-denied',
  'control-reject-reinit-session', 'control-reject-reinit-uuid', 'control-native-reinit',
  'control-native-init', 'control-native-ack-call', 'control-native-ack-result',
  'control-input-sent', 'control-stream-ended', 'control-stream-failed',
  'control-interrupt-failed', 'control-input-failed', 'control-close-start',
  'control-close-completed', 'control-close-failed', 'control-worker-start', 'control-setup-failed',
] as const;
export type ControlDiagnosticStage = typeof controlDiagnosticStages[number];
