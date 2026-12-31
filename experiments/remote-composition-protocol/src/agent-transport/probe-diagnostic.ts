export type ProbeFailure = 'probe-deadline' | 'supervisor-deadline' | 'local-runtime-missing' | 'auth-rejected'
  | 'rate-limited' | 'network' | 'response-unverified' | 'unknown';
export const probeFailures: ReadonlySet<string> = new Set(['probe-deadline', 'supervisor-deadline', 'local-runtime-missing',
  'auth-rejected', 'rate-limited', 'network', 'response-unverified', 'unknown']);

/** Structured evidence only. Do not infer categories from arbitrary SDK text. */
export function classifyProbeFailure(error: unknown): ProbeFailure {
  if (!error || typeof error !== 'object') return 'unknown';

  const value = error as { code?: unknown; status?: unknown };

  if (value.code === 'ENOENT') return 'local-runtime-missing';

  // Installed ACP RequestError.authRequired() uses -32000.
  if (value.code === -32000 || value.status === 401) return 'auth-rejected';

  if (value.status === 429) return 'rate-limited';

  if (['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH'].includes(value.code as string)) return 'network';

  return 'unknown';
}
