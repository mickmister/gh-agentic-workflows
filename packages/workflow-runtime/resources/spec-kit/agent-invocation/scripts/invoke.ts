// Self-contained native package transport. No authority or native paths in graph inputs.
import { request } from 'node:http';
const socket = process.env.WORKFLOW_TOOL_SOCKET, token = process.env.WORKFLOW_TOOL_TOKEN;
if (!socket || !token) throw new Error('Missing trusted native workflow transport');
const fields = ['execution_ref', 'invocation_key', 'logical_generation', 'harness', 'model', 'prompt_ref', 'payload', 'session_ref', 'result_schema_ref', 'tool_policy_ref'];
const args = Object.fromEntries(fields.map(key => [key, process.env[key.toUpperCase()] ?? '']));
const controller = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => controller.abort(new Error('Native client canceled')));
const value = await new Promise<unknown>((resolve, reject) => {
  const req = request({ socketPath: socket, path: '/tool', method: 'POST', signal: controller.signal,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } }, res => {
    const parts: Buffer[] = []; let bytes = 0;
    res.on('data', (part: Buffer) => { bytes += part.length; if (bytes > 256000) req.destroy(new Error('Invocation response exceeds bound')); else parts.push(part); });
    res.on('error', reject);
    res.on('end', () => { try {
      const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
      if (res.statusCode !== 200 || body.error) throw new Error('Agent invocation failed; reconcile without replay');
      resolve(body.value);
    } catch (error) { reject(error); } });
  });
  req.on('error', reject);
  req.end(JSON.stringify({ name: 'agent_invoke', args, callId: args.invocation_key }));
});
console.log(JSON.stringify(value));
