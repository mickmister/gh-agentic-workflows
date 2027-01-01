import { createHash } from 'node:crypto';
import { AdmissionAuthority, digest } from '../../workflow-tools/src/admission.ts';
import { bounded } from './local-lifecycle.ts';
import { readPrivateFile } from './local-files.ts';

export const bytesHash = (body: Uint8Array) => createHash('sha256').update(body).digest('hex');

/** Exact authority-backed origins and engine run only; no recursive discovery. */
export async function nativeEvidencePlan(authority: AdmissionAuthority, id: string, home: string, signal: AbortSignal) {
  const current = await bounded(authority.records.read(id), signal);
  const definition = current?.value.receipt.resolved.definition;
  const launch = current?.value.launch;
  const bound = current?.value.receipt.id === id && definition && launch
    && current.value.receipt.resolved.runtime.repository === launch.repository && current.value.receipt.workspace === launch.workspace;
  const native = current?.value.receipt.result?.native as { runId?: string; checkpointDigest?: string; independentSessions?: string[] } | undefined;
  const paths = ['engine-output.json'];
  const missing: string[] = [];
  const validation: Record<string, { status: string; nativeId?: string; sha256?: string; definitionDigest?: string; runtimeDigest?: string; execution?: string }> = {};

  if (!native || !/^[a-f0-9]{8}$/.test(native.runId ?? '') || !native.independentSessions
    || native.independentSessions.length !== 2 || new Set(native.independentSessions).size !== 2
    || native.independentSessions.some(origin => !/^[a-f0-9]{64}$/.test(origin))) {
    missing.push('Native completion/run/independent origins not produced or not verified');
    const attempts = current?.value.nativeAttempts;

    for (const run of attempts?.runs ?? []) {
      const path = `engine/.specify/workflows/runs/${run}/state.json`;

      try {
        const body = await readPrivateFile(home, path, signal, 2048000);
        let status = 'unverified-malformed';

        try {
          const state = JSON.parse(body.toString('utf8'));

          status = bound && state.run_id === run && state.workflow_id === 'development' && state.inputs?.execution === id
            ? 'identity-verified-unsettled' : 'identity-mismatch';
        } catch { /* bounded raw bytes remain evidence, never completion */ }

        validation[path] = { status, sha256: bytesHash(body), execution: id,
          definitionDigest: digest(definition), runtimeDigest: digest(current!.value.receipt.resolved.runtime) };
        paths.push(path);
        missing.push(`Unsettled checkpoint (${status}), not completion: ${run}`);
      } catch { missing.push(`Attempt checkpoint missing/not-produced/unreadable: ${run}`); }
    }

    for (const origin of attempts?.origins ?? []) {
      const child = await bounded(authority.records.read(origin), signal);

      if (child?.value.actor !== current?.value.actor || child?.value.receipt.resolved.intent.input.execution_ref !== id) {
        missing.push(`Attempt binding invalid: ${origin}`); continue;
      }

      const path = `native/${origin}/session.jsonl`;

      try {
        const body = await readPrivateFile(home, path, signal, Infinity);
        const header = JSON.parse(body.toString('utf8').split('\n')[0]);

        if (header.type !== 'session' || typeof header.id !== 'string' || !/^[a-f0-9-]{36}$/.test(header.id)) throw Error('Invalid native identity');

        const head = child.value.session;

        if (head && (head.parent !== id || head.nativeId !== header.id)) throw Error('Foreign native identity');

        validation[path] = { status: head ? 'identity-verified-unsettled' : 'header-only-unsettled', nativeId: header.id, sha256: bytesHash(body) };
        paths.push(path);
      } catch { missing.push(`Attempt session missing/identity-invalid: ${origin}`); }

      missing.push(`Unsettled native attempt, not a completed prefix: ${origin}`);
    }

    return { paths, missing, validation };
  }

  const checkpoint = `engine/.specify/workflows/runs/${native.runId}/state.json`;

  paths.push(checkpoint);

  try {
    if (digest(JSON.parse((await readPrivateFile(home, checkpoint, signal, 2048000)).toString('utf8'))) !== native.checkpointDigest)
      missing.push('Native checkpoint digest mismatch');
  } catch { missing.push('Native checkpoint missing/unreadable'); }

  for (const origin of native.independentSessions) {
    const path = `native/${origin}/session.jsonl`;

    paths.push(path);

    try {
      const child = await bounded(authority.records.read(origin), signal);
      const head = child?.value.session;

      if (child?.value.actor !== current?.value.actor || child?.value.receipt.resolved.intent.input.execution_ref !== id || head?.parent !== id) throw Error('Foreign native parent');

      const body = await readPrivateFile(home, path, signal, Infinity);

      if (!head || body.length !== head.bytes || bytesHash(body) !== head.prefixDigest
        || JSON.parse(body.toString('utf8').split('\n')[0]).id !== head.nativeId) missing.push(`Native prefix mismatch: ${origin}`);
    } catch { missing.push(`Native session missing/unreadable: ${origin}`); }
  }

  return { paths, missing, validation };
}
