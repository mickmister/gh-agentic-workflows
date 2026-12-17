// Self-contained native package transport. No authority or native paths in graph inputs.
import { request } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
const socket = process.env.WORKFLOW_TOOL_SOCKET, token = process.env.WORKFLOW_TOOL_TOKEN;
if (!socket || !token) throw new Error('Missing trusted native workflow transport');
const fields = ['execution_ref', 'invocation_key', 'logical_generation', 'harness', 'model', 'prompt_ref', 'payload', 'session_ref', 'result_schema_ref', 'tool_policy_ref'];
const args = Object.fromEntries(fields.map(key => [key, process.env[key.toUpperCase()] ?? '']));
const controller = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => controller.abort(new Error('Native client canceled')));
let status: number | undefined;
const responseParts: Buffer[] = []; let retainedResponseBytes = 0;
const value = await new Promise<unknown>((resolve, reject) => {
  const req = request({ socketPath: socket, path: '/tool', method: 'POST', signal: controller.signal,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } }, res => {
    status = res.statusCode;
    const parts: Buffer[] = []; let bytes = 0;
    res.on('data', (part: Buffer) => {
      const prefix = part.subarray(0, Math.max(0, 8000 - retainedResponseBytes));
      if (prefix.length) responseParts.push(prefix); retainedResponseBytes += prefix.length;
      bytes += part.length; if (bytes > 256000) req.destroy(new Error('Invocation response exceeds bound')); else parts.push(part); });
    res.on('error', reject);
    res.on('aborted', () => reject(new Error('Bridge response disconnected')));
    res.on('end', () => { try {
      const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
      if (res.statusCode !== 200 || body.error) {
        // Only allowlisted classifications/host-derived relative refs cross
        // into Spec Kit logs. Never echo a provider body or arbitrary error.
        const kinds = ['process-exit', 'process-signal', 'process-spawn', 'output-bound', 'canceled', 'deadline', 'containment', 'capture', 'host', 'unresolved-effects', 'cleanup'];
        const kind = body.failure?.category === 'native' && kinds.includes(body.failure.kind) ? body.failure.kind : 'transport';
        const ref = typeof body.evidenceRef === 'string' && /^native\/[a-f0-9]{64}\/failure\.json$/.test(body.evidenceRef) ? `; private evidence: ${body.evidenceRef}` : '';
        if (kind !== 'transport' && ref) throw new Error(`Agent invocation failed (${kind}); reconcile without replay${ref}`);
        throw new Error('Unclassified bridge HTTP failure');
      }
      resolve(body.value);
    } catch (error) { reject(error); } });
  });
  req.on('error', reject);
  req.end(JSON.stringify({ name: 'agent_invoke', args, callId: args.invocation_key }));
}).catch(async error => {
  if (error instanceof Error && /^Agent invocation failed \((process-exit|process-signal|process-spawn|output-bound|canceled|deadline|containment|capture|host|unresolved-effects|cleanup|transport)\); reconcile without replay(?:; private evidence: native\/[a-f0-9]{64}\/failure\.json)?$/.test(error.message)) throw error;
  // Directory supplied only by trusted parent launch environment, never args
  // or graph inputs. Exclusive bounded slots avoid overwrite/concurrent replay.
  let ref = '';
  const directory = process.env.WORKFLOW_BRIDGE_DIAGNOSTICS;
  if (directory) {
    const clip = (value: unknown) => typeof value === 'string' ? Buffer.from(value).subarray(0, 4000).toString('utf8') : undefined;
    const e = error as { message?: unknown; stack?: unknown; code?: unknown };
    const artifact = JSON.stringify({ version: 1, status: 'failed', kind: 'transport', replayAuthorized: false,
      httpStatus: status, message: clip(e?.message), stack: clip(e?.stack), code: clip(e?.code),
      response: Buffer.concat(responseParts).toString('base64') });
    for (let slot = 0; slot < 64; slot++) {
      try {
        await writeFile(join(directory, `failure-${slot}.json`), artifact, { flag: 'wx', mode: 0o600 });
        ref = `; private evidence: bridge-diagnostics/failure-${slot}.json`; break;
      } catch (failure) { if ((failure as NodeJS.ErrnoException).code !== 'EEXIST') break; }
    }
  }
  throw new Error(`Agent invocation failed (transport); reconcile without replay${ref}`);
});
console.log(JSON.stringify(value));
