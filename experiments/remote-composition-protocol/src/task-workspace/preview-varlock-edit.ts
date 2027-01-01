import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isDeepStrictEqual as exact } from 'node:util';
import { nativeReminderContract } from './preview-varlock-native-contract.js';
import { editCall, editPrompt, editReply } from '../agent-transport/preview-edit.js';

export type EditProof = { requests: number; invalidated: boolean; shapes: boolean[]; completed: boolean; requestShapes?: boolean[]; summaryMatches?: boolean };

/** Require one and only one proxy summary, never select a favorable receipt. */
export function matchingEditSummary(stderr: string): boolean {
  const summaries = stderr.split('\n').filter(line => /^Proxy session .* summary:/.test(line));

  return summaries.length === 1 && /^Proxy session \S+ summary: req=3 matched=3 blocked=0\s*$/.test(summaries[0]);
}

const nativeSuffixDigest = '07ae8cd1b3507969e29b5bbac0c70915c629507a5e3ece363d4fba65aa31afe0';

/** Native entry has no configurable digest, suffix or predicate argument. */
export function editHandler(proof: EditProof, synthetic: string, cwd: string, retained?: (history: unknown[]) => void) {
  return createEditHandler(proof, synthetic, cwd, nativeSuffixDigest, retained);
}

/** Separate controlled-test seam; never called by native composition. */
export function syntheticEditHandlerForTest(proof: EditProof, synthetic: string, cwd: string, suffix: string, retained?: (history: unknown[]) => void) {
  return createEditHandler(proof, synthetic, cwd, createHash('sha256').update(suffix, 'utf8').digest('hex'), retained);
}

function createEditHandler(proof: EditProof, synthetic: string, cwd: string, suffixDigest: string, retained?: (history: unknown[]) => void) {
  let ready = 0;
  let reminder: string | undefined;

  return async (req: IncomingMessage, res: ServerResponse) => {
    const slot = ++proof.requests;
    const ordered = slot === ready + 1 && slot <= 3;

    if (!ordered) proof.invalidated = true;

    try {
      let body = '';

      for await (const chunk of req) { body += chunk;

 if (body.length > 1024 * 1024) throw Error(); }

      const input = JSON.parse(body);
      const tools = input.tools;
      const transport = ordered && !proof.invalidated && req.method === 'POST' && req.url === '/v1/messages?beta=true' && req.headers['x-api-key'] === synthetic && input.stream === true &&
        Array.isArray(tools) && tools.length === 2 && ['Read', 'Edit'].every(name => tools.filter((tool: any) => tool.name === name && typeof tool.description === 'string' && tool.input_schema?.type === 'object').length === 1);
      const first = input.messages?.[0];

      if (slot === 1 && first?.content?.length === 2 && nativeReminderContract(first.content[0])) reminder = first.content[0].text;

      const history: unknown[] = [{ role: 'user', content: [{ type: 'text', text: reminder }, { type: 'text', text: editPrompt(cwd), ...(slot === 1 ? { cache_control: { type: 'ephemeral' } } : {}) }] }];

      for (let index = 0; index < slot - 1; index++) {
        history.push({ role: 'assistant', content: [editCall(cwd, index)] });
        const result = input.messages?.[2 + index * 2];
        let editContent = '';

        if (index === 1) {
          const content = result?.content?.[0]?.content;
          const prefix = `The file ${cwd}/value.cjs has been updated successfully.`;

          if (typeof content !== 'string' || !content.startsWith(prefix)) throw Error();

          const suffix = content.slice(prefix.length);

          if ([...suffix].length !== 66 || !suffix.startsWith(' ') || /[\r\n\u2028\u2029]/u.test(suffix) ||
            createHash('sha256').update(suffix, 'utf8').digest('hex') !== suffixDigest) throw Error();

          // Reuse only the suffix already bound by length/shape and pinned digest;
          // independently construct the complete envelope below, never copy it.
          editContent = prefix + suffix;
        }

        const expected = { role: 'user', content: [{ type: 'tool_result', tool_use_id: editCall(cwd, index).id,
          content: index === 0 ? '1\tmodule.exports = 0;\n2\t' : editContent,
          ...(index === slot - 2 ? { cache_control: { type: 'ephemeral' } } : {}) }] };
        const shape = exact(result, expected);

        if (index === slot - 2) proof.shapes[index] = shape;

        if (!shape) throw Error();

        history.push(expected);
      }

      const requestExact = transport && !!reminder && exact(input.messages, history);

      (proof.requestShapes ??= [])[slot - 1] = requestExact;

      if (!requestExact) throw Error();

      if (slot === 3 && retained) {
        const prior = structuredClone(history) as any[];

        delete prior[4].content[0].cache_control;
        prior.push({ role: 'assistant', content: [{ type: 'text', text: editReply }] });
        retained(prior);
      }

      const call = editCall(cwd, slot - 1);
      const events = [
        ['message_start', { type: 'message_start', message: { id: `msg_edit_${slot}`, type: 'message', role: 'assistant', model: 'claude-sonnet-4-6', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } }],
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: slot < 3 ? { ...call, input: {} } : { type: 'text', text: '' } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: slot < 3 ? { type: 'input_json_delta', partial_json: JSON.stringify(call.input) } : { type: 'text_delta', text: editReply } }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: slot < 3 ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }],
        ['message_stop', { type: 'message_stop' }],
      ];

      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''));

      if (!proof.invalidated) ready = slot;

      proof.completed = ready === 3 && !proof.invalidated;
    } catch { proof.invalidated = true; proof.completed = false; res.writeHead(400); res.end(); }
  };
}
