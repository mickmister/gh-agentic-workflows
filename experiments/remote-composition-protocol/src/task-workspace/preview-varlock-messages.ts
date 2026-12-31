import { nativeMessagesContract } from './preview-varlock-native-contract.js';
import { lstat, readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const fixtureReply = 'PREVIEW_OFFLINE_OK';
export const fixturePrompt = 'Return the fixed offline fixture reply. Do not use tools.';
export type RequestDiagnostic = {
  authenticationMatches: boolean; methodMatches: boolean; pathMatches: boolean; queryPresent: boolean;
  parsed: boolean; prompt: 'exact' | 'additional-text' | 'block-metadata' | 'other' | 'unparsed';
  tools: 'absent' | 'empty' | 'nonempty' | 'malformed' | 'unparsed';
  streaming: 'absent' | 'yes' | 'no' | 'malformed' | 'unparsed';
  accepted: boolean; responseSent: boolean; replySent: boolean;
};
export type MessagesProof = { received: boolean; authenticationMatches: boolean; requestAccepted: boolean; replySent: boolean; invalidated?: boolean; requests?: RequestDiagnostic[] };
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

function promptClass(messages: unknown): RequestDiagnostic['prompt'] {
  if (!Array.isArray(messages) || messages.length !== 1 || messages[0]?.role !== 'user') return 'other';

  const content = messages[0].content;

  if (fixedContent(content)) return 'exact';

  if (typeof content === 'string') return content.includes(fixturePrompt) ? 'additional-text' : 'other';

  if (!Array.isArray(content)) return 'other';

  if (content.length === 1 && content[0]?.type === 'text' && content[0]?.text === fixturePrompt) return 'block-metadata';

  if (content.some(block => block?.type === 'text' && typeof block.text === 'string' && block.text.includes(fixturePrompt))) return 'additional-text';

  return 'other';
}

/** No headers, bodies, prompts, or native session payloads are retained. */
export function messagesHandler(proof: MessagesProof, synthetic: string, contract: 'controlled' | 'native' = 'controlled') {
  return async (request: IncomingMessage, response: ServerResponse) => {
    // Reserve the single request before awaiting its body (also rejects overlap).
    const additional = proof.received;
    const diagnostic: RequestDiagnostic = {
      authenticationMatches: request.headers['x-api-key'] === synthetic, methodMatches: request.method === 'POST',
      pathMatches: request.url?.split('?')[0] === '/v1/messages', queryPresent: request.url?.includes('?') === true,
      parsed: false, prompt: 'unparsed', tools: 'unparsed', streaming: 'unparsed', accepted: false, responseSent: false, replySent: false,
    };

    // Diagnostic retention bound only, not a product request allowance. Later
    // requests still invalidate qualification, but retain no extra records.
    proof.requests ??= [];

    if (proof.requests.length < 2) proof.requests.push(diagnostic);

    proof.received = true;

    if (additional) proof.invalidated = true;

    const authenticated = request.headers['x-api-key'] === synthetic;

    proof.authenticationMatches = authenticated && !proof.invalidated;
    let body = '';

    try {
      for await (const chunk of request) body += chunk;

      const input = JSON.parse(body) as { messages?: Array<{ role: string; content: unknown }>; tools?: unknown[]; stream?: boolean };

      diagnostic.parsed = true;
      diagnostic.prompt = promptClass(input?.messages);
      diagnostic.tools = input && !Object.hasOwn(input, 'tools') ? 'absent' : Array.isArray(input?.tools) ? input.tools.length === 0 ? 'empty' : 'nonempty' : 'malformed';
      diagnostic.streaming = input && !Object.hasOwn(input, 'stream') ? 'absent' : input?.stream === true ? 'yes' : input?.stream === false ? 'no' : 'malformed';

      const controlledShape = Array.isArray(input.messages) && input.messages.length === 1 && input.messages[0]?.role === 'user' && fixedContent(input.messages[0].content) &&
        (input.tools === undefined || (Array.isArray(input.tools) && input.tools.length === 0)) &&
        (input.stream === undefined || typeof input.stream === 'boolean');
      const shape = contract === 'native' ? nativeMessagesContract(input) : controlledShape;
      const expectedUrl = contract === 'native' ? '/v1/messages?beta=true' : '/v1/messages';

      // Native exactness describes the whole pinned envelope, not merely the
      // controlled prompt text. Keep mismatch hints, but never inherit exact.
      if (contract === 'native') diagnostic.prompt = shape ? 'exact' : diagnostic.prompt === 'exact' ? 'other' : diagnostic.prompt;

      proof.requestAccepted = request.method === 'POST' && request.url === expectedUrl && proof.authenticationMatches &&
        !proof.invalidated && shape;

      diagnostic.accepted = proof.requestAccepted;

      if (!proof.requestAccepted) {
        proof.invalidated = true;
        proof.replySent = false;
        response.writeHead(400); response.end();
        diagnostic.responseSent = true;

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

      diagnostic.responseSent = true;
      diagnostic.replySent = true;
    } catch {
      proof.invalidated = true;
      proof.requestAccepted = false;
      proof.replySent = false;
      response.writeHead(400); response.end();
      diagnostic.responseSent = true;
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
