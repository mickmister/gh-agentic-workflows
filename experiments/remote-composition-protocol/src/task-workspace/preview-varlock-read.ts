import type { IncomingMessage, ServerResponse } from 'node:http';
import { fixturePrompt, fixtureReply } from './preview-varlock-messages.js';
import { nativeMessagesContract } from './preview-varlock-native-contract.js';

export const readContents = 'PREVIEW_READ_SYNTHETIC_ONLY';
export const readPrompt = 'Use Read once on the file preview-read.txt in the current directory. Then return the fixed offline fixture reply.';
const toolId = 'toolu_preview_read_once';

export const readDiagnosticKeys = ['parsed', 'orderedArrival', 'authenticationMatches', 'urlMatches', 'toolsMatch', 'streaming',
  'threeMessages', 'firstHistoryAvailable', 'firstExact', 'firstOriginalExact', 'firstCacheChanged', 'assistantExact',
  'userRole', 'oneResultBlock', 'resultType', 'resultIdMatches', 'errorAbsent', 'errorFalse', 'ephemeralCache',
  'resultExact', 'textString', 'markerPresent', 'numberedPrefix', 'numberedLinePresent', 'exactNumberedText',
  'bareMarkerText', 'trailingNewline', 'endsSystemReminder'] as const;
export type ReadDiagnostic = Record<typeof readDiagnosticKeys[number], boolean>;
export type ReadProof = { requests: number; firstAccepted: boolean; resultMatches: boolean; replySent: boolean; invalidated: boolean; secondRequest?: ReadDiagnostic };

/** Explicit fixed-key projection also used at the native serialization boundary. */
export function projectReadDiagnostic(input: ReadDiagnostic): ReadDiagnostic {
  return Object.fromEntries(readDiagnosticKeys.map(key => [key, input[key] === true])) as ReadDiagnostic;
}

// Independently construct the sole permitted second-turn user history. The
// reminder text comes only from the already validated first envelope. No input
// mutation, generic stripping, or wildcard metadata normalization is used.
function expectedHistory(first: unknown[] | undefined): unknown {
  if (!first) return undefined;

  const reminder = (first[0] as { content: Array<{ text: string }> }).content[0].text;

  return { role: 'user', content: [{ type: 'text', text: reminder }, { type: 'text', text: readPrompt }] };
}

function expectedResult() {
  return { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId,
    content: `1\t${readContents}`, cache_control: { type: 'ephemeral' } }] };
}

function secondDiagnostic(input: any, first: unknown[] | undefined, path: string, ordered: boolean, req: IncomingMessage, synthetic: string, toolsMatch: boolean): ReadDiagnostic {
  const messages = input?.messages;
  const user = messages?.[2];
  const block = Array.isArray(user?.content) && user.content.length === 1 ? user.content[0] : undefined;
  const text: string | undefined = typeof block?.content === 'string' ? block.content : undefined;
  const firstAvailable = first !== undefined;
  const firstExact = firstAvailable && exact(messages?.[0], expectedHistory(first));
  const firstOriginalExact = firstAvailable && exact(messages?.[0], first[0]);

  return { parsed: true, orderedArrival: ordered, authenticationMatches: req.headers['x-api-key'] === synthetic,
    urlMatches: req.method === 'POST' && req.url === '/v1/messages?beta=true', toolsMatch, streaming: input?.stream === true,
    threeMessages: Array.isArray(messages) && messages.length === 3, firstHistoryAvailable: firstAvailable,
    firstExact, firstOriginalExact, firstCacheChanged: firstExact && !firstOriginalExact,
    assistantExact: exact(messages?.[1], { role: 'assistant', content: [readTool(path)] }),
    userRole: user?.role === 'user', oneResultBlock: block !== undefined, resultType: block?.type === 'tool_result',
    resultIdMatches: block?.tool_use_id === toolId, errorAbsent: block !== null && typeof block === 'object' && !Object.hasOwn(block, 'is_error'),
    errorFalse: block?.is_error === false, ephemeralCache: exact(block?.cache_control, { type: 'ephemeral' }),
    resultExact: exact(user, expectedResult()),
    textString: text !== undefined, markerPresent: text?.includes(readContents) === true,
    numberedPrefix: text?.startsWith(`1\t${readContents}`) === true,
    numberedLinePresent: text?.split('\n').some(line => line === `1\t${readContents}`) === true,
    exactNumberedText: text === `1\t${readContents}`, bareMarkerText: text === readContents,
    trailingNewline: text?.endsWith('\n') === true, endsSystemReminder: text?.endsWith('</system-reminder>') === true };
}

export function newReadProof(): ReadProof {
  return { requests: 0, firstAccepted: false, resultMatches: false, replySent: false, invalidated: false };
}

function exact(value: unknown, expected: unknown): boolean {
  if (value === null || expected === null || typeof value !== 'object' || typeof expected !== 'object') return value === expected;

  if (Array.isArray(value) !== Array.isArray(expected)) return false;

  const a = value as Record<string, unknown>, b = expected as Record<string, unknown>;

  return Object.keys(a).length === Object.keys(b).length && Object.keys(b).every(key => Object.hasOwn(a, key) && exact(a[key], b[key]));
}

export function readTool(path: string) {
  return { type: 'tool_use', id: toolId, name: 'Read', input: { file_path: path } };
}

/** Separate two-turn canary, never a fallback for no-tools qualification. */
export function readHandler(proof: ReadProof, synthetic: string, path: string) {
  let firstMessages: unknown[] | undefined;
  let stage: 'initial' | 'reading-first' | 'read-emitted' | 'reading-result' | 'complete' | 'invalid' = 'initial';

  function invalidate() {
    stage = 'invalid';
    proof.invalidated = true;
    proof.resultMatches = false;
    proof.replySent = false;
  }

  return async (req: IncomingMessage, res: ServerResponse) => {
    const turn = ++proof.requests;

    // Reserve the stage at arrival, before any body await. A pending first
    // request cannot authorize an already-arrived second request retroactively.
    const ordered = !proof.invalidated && ((turn === 1 && stage === 'initial') || (turn === 2 && stage === 'read-emitted'));

    if (turn === 2) proof.secondRequest = { ...projectReadDiagnostic({} as ReadDiagnostic), orderedArrival: ordered,
      authenticationMatches: req.headers['x-api-key'] === synthetic, urlMatches: req.method === 'POST' && req.url === '/v1/messages?beta=true' };

    if (!ordered) invalidate();
    else stage = turn === 1 ? 'reading-first' : 'reading-result';

    try {
      let body = '';

      for await (const chunk of req) body += chunk;

      const input = JSON.parse(body);
      const toolsMatch = Array.isArray(input?.tools) && input.tools.length === 1 && input.tools[0]?.name === 'Read' &&
        typeof input.tools[0]?.description === 'string' && input.tools[0]?.input_schema?.type === 'object';

      if (turn === 2) proof.secondRequest = secondDiagnostic(input, firstMessages, path, ordered, req, synthetic, toolsMatch);

      let valid = !proof.invalidated && req.method === 'POST' && req.url === '/v1/messages?beta=true' && req.headers['x-api-key'] === synthetic && input.stream === true && toolsMatch;

      if (turn === 1) {
        const content = input.messages?.[0]?.content;
        const promptMatches = Array.isArray(content) && content.length === 2 && content[1]?.text === readPrompt;
        const normalized = { ...input, tools: [], messages: Array.isArray(input.messages) ? input.messages.map((message: { content: unknown[] }) => ({ ...message,
          content: Array.isArray(message.content) ? message.content.map((block, index) => index === 1 ? { ...(block as object), text: fixturePrompt } : block) : message.content })) : input.messages };

        valid = valid && promptMatches && nativeMessagesContract(normalized);
        proof.firstAccepted = valid;

        if (valid) firstMessages = input.messages;
      } else {
        valid = valid && turn === 2 && proof.firstAccepted && exact(input.messages,
          [expectedHistory(firstMessages), { role: 'assistant', content: [readTool(path)] }, expectedResult()]);
        proof.resultMatches = valid;
      }

      if (!valid) throw Error('Rejected');

      const content = turn === 1 ? [readTool(path)] : [{ type: 'text', text: fixtureReply }];
      const message = { id: 'msg_preview_read', type: 'message', role: 'assistant', model: 'claude-sonnet-4-6', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } };
      const block = content[0];
      const events = [ ['message_start', { type: 'message_start', message }],
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: turn === 1 ? { ...readTool(path), input: {} } : { type: 'text', text: '' } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: turn === 1 ? { type: 'input_json_delta', partial_json: JSON.stringify(readTool(path).input) } : { type: 'text_delta', text: (block as { text: string }).text } }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: turn === 1 ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }],
        ['message_stop', { type: 'message_stop' }] ];

      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''));

      // No pending handler may recover after another arrival invalidated us.
      if (!proof.invalidated) {
        stage = turn === 1 ? 'read-emitted' : 'complete';

        if (turn === 2) proof.replySent = true;
      }
    } catch {
      invalidate();
      res.writeHead(400); res.end();
    }
  };
}

export function qualifiesRead(proof: ReadProof, stderr: string, exit: number | null, signal: string | null, reply: boolean): boolean {
  const summaries = [...stderr.matchAll(/^Proxy session \S+ summary: req=(\d+) matched=(\d+) blocked=(\d+)\s*$/gm)];

  return exit === 0 && signal === null && reply && proof.requests === 2 && proof.firstAccepted && proof.resultMatches && proof.replySent && !proof.invalidated &&
    summaries.length === 1 && summaries[0][1] === '2' && summaries[0][2] === '2' && summaries[0][3] === '0';
}
