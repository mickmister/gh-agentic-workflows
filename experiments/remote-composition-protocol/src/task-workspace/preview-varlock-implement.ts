import type { IncomingMessage, ServerResponse } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import { nativeReminderContract } from './preview-varlock-native-contract.js';
import { implementEnvelope, implementPrompt, implementReply, type ImplementContract } from '../agent-transport/preview-implement.js';

export { implementReply };

export type ImplementProof = { requests: number; firstAccepted: boolean; acknowledgement: boolean; replySent: boolean; invalidated: boolean };

export function newImplementProof(): ImplementProof {
  return { requests: 0, firstAccepted: false, acknowledgement: false, replySent: false, invalidated: false };
}

const tool = 'mcp__preview__submit_implementation';
const id = 'toolu_offline_implementation';

export function implementHandler(proof: ImplementProof, synthetic: string, cwd: string, contract?: ImplementContract, retained?: readonly unknown[]) {
  const call = () => ({ type: 'tool_use', id, name: tool, input: implementEnvelope(contract) });
  let stage: 'initial' | 'pending' | 'emitted' | 'done' | 'invalid' = 'initial';
  let original: unknown;

  return async (req: IncomingMessage, res: ServerResponse) => {
    const turn = ++proof.requests;
    const ordered = !proof.invalidated && ((turn === 1 && stage === 'initial') || (turn === 2 && stage === 'emitted'));

    if (!ordered) { stage = 'invalid'; proof.invalidated = true; }
    else stage = 'pending';

    try {
      let body = '';

      for await (const chunk of req) {
        body += chunk;

        if (Buffer.byteLength(body) > 1024 * 1024) throw Error('Body limit');
      }

      const input = JSON.parse(body);
      const messages = input?.messages;
      const tools = input?.tools;
      let valid = !proof.invalidated && req.method === 'POST' && req.url === '/v1/messages?beta=true' && req.headers['x-api-key'] === synthetic &&
        input.stream === true && Array.isArray(tools) && tools.length === 1 && tools[0]?.name === tool;

      if (turn === 1) {
        // SDK prompt shape is intentionally pinned, not substring searched.
        const reminder = messages?.[retained?.length ?? 0]?.content?.[0];

        // Resume retains the original reminder in the six-message Edit history;
        // it does not emit another reminder alongside the new prompt.
        const prefix = retained === undefined ? (nativeReminderContract(reminder) ? [{ type: 'text', text: reminder.text }] : undefined)
          : retained.length === 6 ? [] : undefined;

        valid = valid && prefix !== undefined && isDeepStrictEqual(messages, [...(retained ?? []), { role: 'user', content: [
          ...prefix,
          { type: 'text', text: implementPrompt(cwd, contract), cache_control: { type: 'ephemeral' } },
        ] }]);
        proof.firstAccepted = valid;

        // Rebuild the uncached prompt, preserving only the validated fresh
        // reminder when applicable. Never normalize retained history.
        if (valid) original = { role: 'user', content: [
          ...prefix!, { type: 'text', text: implementPrompt(cwd, contract) },
        ] };
      } else {
        valid = valid && turn === 2 && proof.firstAccepted && isDeepStrictEqual(messages, [...(retained ?? []), original,
          { role: 'assistant', content: [call()] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: id,
            content: [{ type: 'text', text: 'accepted pending successful turn' }], cache_control: { type: 'ephemeral' } }] }]);
        proof.acknowledgement = valid;
      }

      if (!valid) throw Error('Rejected');

      const events = [
        ['message_start', { type: 'message_start', message: { id: 'msg_offline_implement', type: 'message', role: 'assistant', model: 'claude-sonnet-4-6', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } }],
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: turn === 1 ? { ...call(), input: {} } : { type: 'text', text: '' } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: turn === 1 ? { type: 'input_json_delta', partial_json: JSON.stringify(implementEnvelope(contract)) } : { type: 'text_delta', text: implementReply } }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: turn === 1 ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }],
        ['message_stop', { type: 'message_stop' }],
      ];

      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''));

      if (!proof.invalidated) {
        stage = turn === 1 ? 'emitted' : 'done';

        if (turn === 2) proof.replySent = true;
      }
    } catch {
      stage = 'invalid'; proof.invalidated = true; proof.replySent = false;
      res.writeHead(400); res.end();
    }
  };
}
