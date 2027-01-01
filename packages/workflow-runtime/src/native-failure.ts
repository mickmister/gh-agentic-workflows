import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const nativeFailureKinds = ['process-exit', 'process-signal', 'process-spawn', 'output-bound', 'canceled', 'deadline', 'containment', 'capture', 'host', 'unresolved-effects', 'cleanup'] as const;
export type NativeFailureKind = typeof nativeFailureKinds[number];
export class NativeFailure extends Error {
  readonly kind: NativeFailureKind;
  readonly evidenceRef?: string;
  readonly privateFacts?: unknown;
  constructor(kind: NativeFailureKind, evidenceRef?: string, privateFacts?: unknown) {
    super(`Native invocation failed (${kind}); reconcile without replay${evidenceRef ? `; private evidence: ${evidenceRef}` : ''}`);
    this.kind = kind; this.evidenceRef = evidenceRef; this.privateFacts = privateFacts;
  }
}
const text = (value: string) => Buffer.from(value).subarray(0, 24000).toString('utf8');

export function privateCause(error: unknown): unknown {
  if (error instanceof NativeFailure) return { kind: error.kind, evidenceRef: error.evidenceRef, facts: error.privateFacts };

  if (!(error instanceof Error)) return { message: text(String(error)) };

  const child = error as Error & { code?: unknown; signal?: unknown; stdout?: unknown; stderr?: unknown };

  return { message: text(error.message), stack: text(error.stack ?? ''),
    code: typeof child.code === 'number' ? child.code : typeof child.code === 'string' ? text(child.code) : undefined,
    signal: typeof child.signal === 'string' ? text(child.signal) : undefined,
    stdout: typeof child.stdout === 'string' ? text(child.stdout) : undefined,
    stderr: typeof child.stderr === 'string' ? text(child.stderr) : undefined };
}

/** One fixed artifact per native origin. No raw facts cross the tool wire. */
export async function retainNativeFailure(dir: string, origin: string, primary: unknown, secondary: unknown[] = []) {
  const evidenceRef = `native/${origin}/failure.json`;
  const kind = primary instanceof NativeFailure ? primary.kind : 'host';
  const artifact = { version: 1, status: 'failed', origin, replayAuthorized: false, kind,
    primary: privateCause(primary), secondary: secondary.slice(0, 4).map(error => {
      const facts = privateCause(error), serialized = JSON.stringify(facts);

      return Buffer.byteLength(serialized) <= 8000 ? facts : { truncated: true, prefix: Buffer.from(serialized).subarray(0, 8000).toString('utf8') };
    }) };
  // Fixed 192KB diagnostic budget independent of subprocess output allowance.
  const serialized = JSON.stringify(artifact);

  try {
    await writeFile(join(dir, 'failure.json'), Buffer.byteLength(serialized) <= 192000 ? serialized : JSON.stringify({ ...artifact, primary: { diagnosticTruncated: true, prefix: Buffer.from(JSON.stringify(artifact.primary)).subarray(0, 24000).toString('utf8') }, secondary: [] }), { mode: 0o600 });

    return new NativeFailure(kind, evidenceRef);
  } catch {
    // Storage failure is not a license to expose the cause or claim retention.
    return new NativeFailure(kind);
  }
}
