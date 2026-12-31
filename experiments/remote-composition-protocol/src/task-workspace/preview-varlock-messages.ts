import { lstat, readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const fixtureReply = 'PREVIEW_OFFLINE_OK';
export const fixturePrompt = 'Return the fixed offline fixture reply. Do not use tools.';
export type MessagesProof = { received: boolean; authenticationMatches: boolean; requestAccepted: boolean; replySent: boolean; invalidated?: boolean };
export type ProxyProof = { summaryObserved: boolean; singleMatchedRequest: boolean };

/** Parse only the public CLI summary; never retain native diagnostics. */
export function proxyProof(stderr: string): ProxyProof {
  const summaries = [...stderr.matchAll(/^Proxy session \S+ summary: req=(\d+) matched=(\d+) blocked=(\d+)\s*$/gm)];

  return { summaryObserved: summaries.length === 1,
    singleMatchedRequest: summaries.length === 1 && summaries[0][1] === '1' && summaries[0][2] === '1' && summaries[0][3] === '0' };
}

export function qualifiesMessages(proof: MessagesProof, proxy: ProxyProof, exit: number | null, signal: string | null, replyObserved: boolean): boolean {
  return exit === 0 && signal === null && replyObserved && proxy.summaryObserved && proxy.singleMatchedRequest &&
    proof.received && proof.authenticationMatches && proof.requestAccepted && proof.replySent && !proof.invalidated;
}

function fixedContent(content: unknown): boolean {
  if (typeof content === 'string') return content === fixturePrompt;

  if (!Array.isArray(content) || content.length !== 1) return false;

  const block = content[0];

  return block !== null && typeof block === 'object' && block.type === 'text' && block.text === fixturePrompt &&
    Object.keys(block).every(key => key === 'type' || key === 'text');
}

/** No headers, bodies, prompts, or native session payloads are retained. */
export function messagesHandler(proof: MessagesProof, synthetic: string) {
  return async (request: IncomingMessage, response: ServerResponse) => {
    // Reserve the single request before awaiting its body (also rejects overlap).
    const additional = proof.received;

    proof.received = true;

    if (additional) proof.invalidated = true;

    const authenticated = request.headers['x-api-key'] === synthetic;

    proof.authenticationMatches = authenticated && !proof.invalidated;
    let body = '';

    try {
      for await (const chunk of request) body += chunk;

      const input = JSON.parse(body) as { messages?: Array<{ role: string; content: unknown }>; tools?: unknown[]; stream?: boolean };

      proof.requestAccepted = request.method === 'POST' && request.url === '/v1/messages' && proof.authenticationMatches &&
        !proof.invalidated && Array.isArray(input.messages) && input.messages.length === 1 && input.messages[0]?.role === 'user' && fixedContent(input.messages[0].content) &&
        (input.tools === undefined || (Array.isArray(input.tools) && input.tools.length === 0)) &&
        (input.stream === undefined || typeof input.stream === 'boolean');

      if (!proof.requestAccepted) {
        proof.invalidated = true;
        proof.replySent = false;
        response.writeHead(400); response.end();

        return;
      }

      const message = { id: 'msg_offline_preview', type: 'message', role: 'assistant', model: 'claude-sonnet-4-6',
        content: [{ type: 'text', text: fixtureReply }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };

      proof.replySent = true;

      if (input.stream) {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        const events = [
          ['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }],
          ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
          ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: fixtureReply } }],
          ['content_block_stop', { type: 'content_block_stop', index: 0 }],
          ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }],
          ['message_stop', { type: 'message_stop' }],
        ];

        response.end(events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''));
      } else {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(message));
      }
    } catch {
      proof.invalidated = true;
      proof.requestAccepted = false;
      proof.replySent = false;
      response.writeHead(400); response.end();
    }
  };
}

/** External container enforcement is mandatory; marker alone is not isolation. */
export async function requireNativeContainer(): Promise<void> {
  if (process.env.PREVIEW_VARLOCK_NATIVE !== 'parent-network-none' || process.platform !== 'linux') throw Error('Parent network-none container required; native not launched');

  await lstat('/.dockerenv');
  const routes = await readFile('/proc/net/route', 'utf8');
  const ipv6 = await readFile('/proc/net/ipv6_route', 'utf8');

  if (routes.trim().split('\n').length !== 1 || ipv6.split('\n').some(line => line.trim() && !line.trim().endsWith(' lo'))) throw Error('Nonloopback routing present; native not launched');
}
