/** Untrusted diagnostic text is reduced to fixed hints, never excerpts or root causes. */
export type DiagnosticCategory = 'incompatible-cli-switch' | 'proxy-policy' | 'tls-trust' | 'connectivity' |
  'authentication-configuration' | 'filesystem' | 'timeout' | 'unknown';
export type NativeDiagnostics = {
  categories: DiagnosticCategory[];
  summary: { count: number; requests: number | null; matched: number | null; blocked: number | null; saturated: boolean };
};

export function classifyNativeDiagnostics(stdout: string, stderr: string, supervisionTimedOut = false): NativeDiagnostics {
  const text = `${stdout}\n${stderr}`;
  const patterns: Array<[DiagnosticCategory, RegExp]> = [
    ['incompatible-cli-switch', /\b(?:unknown|unrecognized|unsupported) (?:option|argument|flag)\b/i],
    ['proxy-policy', /\b(?:egress denied|proxy policy|request blocked by proxy|no matching proxy rule)\b/i],
    ['tls-trust', /\b(?:CERT_HAS_EXPIRED|DEPTH_ZERO_SELF_SIGNED_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE|SELF_SIGNED_CERT_IN_CHAIN|unable to verify the first certificate|self-signed certificate)\b/i],
    ['connectivity', /\b(?:ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ENOTFOUND|ECONNRESET)\b/i],
    ['authentication-configuration', /\b(?:invalid api key|missing api key|authentication required|not logged in|invalid authentication credentials)\b/i],
    ['filesystem', /\b(?:EACCES|EROFS|ENOENT|ENOSPC)\b/],
    ['timeout', /\b(?:ETIMEDOUT|timed out|timeout exceeded)\b/i],
  ];
  const categories = patterns.filter(([, pattern]) => pattern.test(text)).map(([category]) => category);

  if (supervisionTimedOut && !categories.includes('timeout')) categories.push('timeout');

  if (categories.length === 0) categories.push('unknown');

  // Counts are diagnostic only. Saturation never changes the strict qualification parser.
  const summaries = [...stderr.matchAll(/^Proxy session \S+ summary: req=(\d+) matched=(\d+) blocked=(\d+)[ \t]*\r?$/gm)];
  const last = summaries.length === 1 ? summaries[0] : undefined;
  const cap = 1_000;
  const values = last ? last.slice(1).map(value => Math.min(Number(value), cap)) : null;

  return { categories, summary: { count: Math.min(summaries.length, cap), requests: values?.[0] ?? null,
    matched: values?.[1] ?? null, blocked: values?.[2] ?? null,
    saturated: summaries.length > cap || !!last?.slice(1).some(value => Number(value) > cap) } };
}
