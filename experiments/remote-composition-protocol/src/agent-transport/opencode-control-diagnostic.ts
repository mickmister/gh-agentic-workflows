/** Fixed labels only: no native IDs, payloads, prompts or provider errors. */
export const opencodeControlStages = [
  'oc-session', 'oc-active', 'oc-interrupt-sent', 'oc-cancel-accepted', 'oc-cancel-rejected',
  'oc-local-terminal', 'oc-local-not-cancelled', 'oc-native-idle-unobservable',
  'oc-before-active-failed', 'oc-run-failed', 'oc-evidence-rejected', 'oc-permission-denied',
  'oc-setup-failed', 'oc-close-start', 'oc-close-completed', 'oc-close-failed',
] as const;
export type OpencodeControlStage = typeof opencodeControlStages[number];
