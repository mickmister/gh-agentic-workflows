import { createServer } from 'node:http';
import { z } from 'zod';

export const previewTurnCommit = 'b'.repeat(40);
export const previewTurnRun = 'offline-review';
export const previewTurnBinding = z.strictObject({ runId: z.literal(previewTurnRun), operationId: z.literal(JSON.stringify([previewTurnRun, 'reviewer', 0])),
  role: z.literal('reviewer'), sessionId: z.string().min(1), tool: z.literal('submit_review'), candidate: z.literal(previewTurnCommit) });
export const previewTurnResult = Object.freeze({ decision: 'revise' as const, commit: previewTurnCommit, feedback: 'Synthetic fixture requires revision.' });

export function turnContract(runId = previewTurnRun, commit = previewTurnCommit, round = 0) {
  return {
    binding: z.strictObject({ runId: z.literal(runId), operationId: z.literal(JSON.stringify([runId, 'reviewer', round])),
      role: z.literal('reviewer'), sessionId: z.string().min(1), tool: z.literal('submit_review'), candidate: z.literal(commit) }),
    result: { ...previewTurnResult, commit },
  };
}

/** Fixed two-request protocol. Never echoes prompt, tool output, headers or errors.
 * The second request must contain the typed acknowledgement of the first call. */
export async function previewTurnFixture(sessionId: string, signal: AbortSignal, evidence: (stage: 'fixture-request' | 'fixture-call' | 'fixture-ack', count: number) => void, contract = turnContract()) {
  let requests = 0; let acknowledged = false; let failed = false;
  let closed = false;
  let completed = 0;
  let closeResult: Promise<void> | undefined;
  let finalResult: Promise<void> | undefined;
  const active = new Set<import('node:http').IncomingMessage>();
  const handlers = new Set<Promise<void>>();
  // Fixed Content-Length protocol: retain offsets and delimiter state, no bytes.
  const connections = new Map<import('node:net').Socket, { consumed: number; received: number; headerEnd: number; matched: number }>();
  const unconsumed = () => [...connections].some(([socket, state]) => socket.bytesRead !== state.consumed);
  const server = createServer((req, res) => {
    // Reserve on arrival, before reading a body. Overlap is never a next step.
    const slot = ++requests;
    const refused = closed || signal.aborted || failed || active.size !== 0 || slot > 2
      || req.method !== 'POST' || req.url !== '/v1/chat/completions';

    if (refused) failed = true;

    const connection = connections.get(req.socket);
    const lengthText = req.headers['content-length'];
    const length = Number(lengthText);
    const bounded = typeof lengthText === 'string' && /^(?:0|[1-9][0-9]*)$/.test(lengthText)
      && Number.isSafeInteger(length) && length > 0 && length <= 1024 * 1024 && req.headers['transfer-encoding'] === undefined;

    if (!bounded || !connection?.headerEnd) failed = true;

    const boundary = connection ? connection.headerEnd + length : 0;

    active.add(req);
    const handling = (async () => {
    try {
      evidence('fixture-request', Math.min(slot, 3));

      if (refused || failed) throw Error();

      let text = ''; let bodyBytes = 0;

      for await (const chunk of req) { bodyBytes += Buffer.byteLength(chunk); text += chunk;

 if (text.length > 1024 * 1024) throw Error(); }

      if (!connection || bodyBytes !== length || connection.received !== boundary) throw Error();

      connection.consumed = boundary;
      connection.headerEnd = 0;
      connection.matched = 0;
      const body = JSON.parse(text);

      if (closed || signal.aborted || failed || !req.complete) throw Error();

      if (body.model !== 'synthetic' || body.stream !== true || !Array.isArray(body.messages)) throw Error();

      let delta: unknown; let finish: string;

      if (slot === 1) {
        const prompts = body.messages.filter((m: { role: string }) => m.role === 'user');
        const admissions: unknown[] = [];

        for (const message of prompts) {
          const content = typeof message.content === 'string' ? message.content
            : Array.isArray(message.content) ? message.content.filter((part: { type: string }) => part.type === 'text').map((part: { text: string }) => part.text).join('\n') : '';

          for (const line of content.split('\n')) {
            if (line.startsWith('Trusted admission: ')) {
              try { admissions.push(JSON.parse(line.slice('Trusted admission: '.length))); } catch { throw Error(); }
            }
          }
        }

        const admitted = admissions.map(value => contract.binding.parse(value));

        if (admitted.length !== 1 || admitted[0].sessionId !== sessionId) throw Error();

        const tools = body.tools?.filter((t: { function?: { name?: string } }) => t.function?.name === 'tanstack_submit_review');

        if (tools?.length !== 1) throw Error();

        delta = { role: 'assistant', tool_calls: [{ index: 0, id: 'call_preview_review', type: 'function', function: {
          name: 'tanstack_submit_review', arguments: JSON.stringify({ ...admitted[0], result: contract.result }),
        } }] }; finish = 'tool_calls'; evidence('fixture-call', 1);
      } else {
        const replies = body.messages.filter((m: { role: string }) => m.role === 'tool');

        if (replies.length !== 1 || replies[0].tool_call_id !== 'call_preview_review') throw Error();

        // OpenAI-compatible tool content is text (possibly a text-part array).
        const raw = replies[0].content;
        const content = typeof raw === 'string' ? raw : Array.isArray(raw) && raw.every(p => p.type === 'text') ? raw.map(p => p.text).join('') : '';
        const ack = z.strictObject({ accepted: z.literal(true) }).parse(JSON.parse(content));

        acknowledged = ack.accepted; evidence('fixture-ack', 1);
        delta = { role: 'assistant', content: 'Synthetic review submitted.' }; finish = 'stop';
      }

      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const frame = (d: unknown, reason: string | null) => `data: ${JSON.stringify({ id: 'chatcmpl-preview', object: 'chat.completion.chunk', created: 0, model: 'synthetic', choices: [{ index: 0, delta: d, finish_reason: reason }] })}\n\n`;

      await new Promise<void>((yes, no) => {
        res.once('finish', yes);
        res.once('close', () => { if (!res.writableFinished) no(Error()); });
        res.once('error', no);
        res.end(frame(delta, null) + frame({}, finish) + 'data: [DONE]\n\n');
      });
      completed++;
    } catch {
      failed = true;

      if (!res.destroyed) { if (!res.headersSent) res.writeHead(400);

 res.end(); }
    } finally { active.delete(req); }
    })();

    handlers.add(handling);
    void handling.finally(() => handlers.delete(handling));
  });

  server.on('connection', socket => {
    const state = { consumed: 0, received: 0, headerEnd: 0, matched: 0 };

    connections.set(socket, state);
    // Public event only; observe ahead of HTTP dispatch, never parse header fields.
    socket.prependListener('data', (chunk: Buffer) => {
      const start = state.received;

      state.received += chunk.length;

      if (closed) failed = true;

      if (state.headerEnd) return;

      const delimiter = [13, 10, 13, 10];

      for (let i = 0; i < chunk.length; i++) {
        const byte = chunk[i];

        state.matched = byte === delimiter[state.matched] ? state.matched + 1 : byte === 13 ? 1 : 0;

        if (state.matched === 4) { state.headerEnd = start + i + 1; break; }
      }
    });

    if (closed) { failed = true; socket.destroy(); }

    socket.on('close', () => {
      if (socket.bytesRead !== state.consumed) failed = true;

      connections.delete(socket);
    });
  });

  // These public events otherwise bypass the ordinary request callback.
  const rejectExpectation = (_req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => {
    failed = true;
    res.writeHead(417, { Connection: 'close' }); res.end();
  };

  server.on('checkExpectation', rejectExpectation);
  server.on('checkContinue', rejectExpectation);
  server.on('upgrade', (_req, socket) => { failed = true; socket.destroy(); });
  server.on('connect', (_req, socket) => { failed = true; socket.destroy(); });
  server.on('clientError', (_error, socket) => { failed = true; socket.destroy(); });

  await new Promise<void>((yes, no) => { server.once('error', no); server.listen(0, '127.0.0.1', yes); });
  const address = server.address();

  if (!address || typeof address === 'string') throw Error('Fixture binding failed');

  const verify = () => {
    if (signal.aborted || failed || active.size || unconsumed() || !acknowledged || requests !== 2 || completed !== 2) throw Error('Fixture protocol incomplete');
  };

  const close = () => {
    closed = true;

    if (active.size || unconsumed()) failed = true;

    closeResult ??= (async () => {
      const stopped = new Promise<void>((yes, no) => server.close(error => error ? no(error) : yes()));

      for (const req of active) req.destroy();
      for (const socket of connections.keys()) socket.destroy();
      server.closeAllConnections();
      await stopped;
      await Promise.allSettled([...handlers]);
      signal.removeEventListener('abort', onAbort);
    })();

    return closeResult;
  };

  const onAbort = () => { failed = true; void close().catch(() => {}); };

  signal.addEventListener('abort', onAbort, { once: true });

  if (signal.aborted) onAbort();

  return { url: `http://127.0.0.1:${address.port}/v1`, verify, close,
    finalize() {
      finalResult ??= close().then(() => { verify(); });

      return finalResult;
    } };

}

/** Fixed local provider configuration, no caller-supplied model/config/permissions. */
export function previewTurnEnvironment(base: NodeJS.ProcessEnv, endpoint: string): NodeJS.ProcessEnv {
  const url = new URL(endpoint);

  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.pathname !== '/v1'
    || url.username || url.password || url.search || url.hash) throw Error('Fixed loopback fixture required');

  return { ...base, OPENCODE_CONFIG_CONTENT: JSON.stringify({ plugin: [], enabled_providers: ['fixture'], model: 'fixture/synthetic',
    provider: { fixture: { npm: '@ai-sdk/openai-compatible', name: 'Offline synthetic fixture', options: { baseURL: url.href, apiKey: 'synthetic-not-a-credential' },
      models: { synthetic: { name: 'synthetic', tool_call: true, limit: { context: 32768, output: 1024 } } } } },
    permission: { '*': 'deny', tanstack_submit_review: 'allow' } }) };
}
