import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { editHandler, syntheticEditHandlerForTest, matchingEditSummary, type EditProof } from './preview-varlock-edit.js';
import { editCall, editPrompt } from '../agent-transport/preview-edit.js';

test('edit proxy receipt requires unique exact summary including contradictory and duplicate negatives', () => {
  const valid = 'Proxy session fixture summary: req=3 matched=3 blocked=0';

  assert.equal(matchingEditSummary(`safe diagnostic\n${valid}\n`), true);

  for (const text of ['', valid + '\n' + valid, valid + '\nProxy session other summary: req=4 matched=3 blocked=1',
    'Proxy session fixture summary: req=3 matched=2 blocked=1', valid + '\nProxy session other summary: malformed']) {
    assert.equal(matchingEditSummary(text), false);
  }
});

const syntheticSuffix = ' ' + 'controlled-fixture-only-'.padEnd(65, 'x');
const suffixMutations: Record<string, string> = {
  'changed-suffix': syntheticSuffix.slice(0, -1) + 'y',
  'short-suffix': syntheticSuffix.slice(0, -1),
  'long-suffix': syntheticSuffix + 'x',
  'missing-space': 'x' + syntheticSuffix.slice(1),
  'newline-suffix': syntheticSuffix.slice(0, -1) + '\n',
  'cr-suffix': syntheticSuffix.slice(0, -1) + '\r',
  'unicode-line': syntheticSuffix.slice(0, -1) + '\u2028',
};

test('strict edit receiver accepts only synthetic exact suffix/envelope and rejects native override attempts', async () => {
  for (const variant of ['valid', 'native-pinned', 'wrong-prefix-path', 'prefix-only', 'extra-block', 'error-flag', 'wrong-id', ...Object.keys(suffixMutations), 'wrong-read', 'wrong-edit', 'outer-read', 'outer-edit', 'changed-retained-result', 'changed-retained-assistant', 'retained-cache', 'bare-read', 'extra']) {
    const proof: EditProof = { requests: 0, invalidated: false, shapes: [], completed: false };
    const cwd = '/tmp/edit-only';
    // Native API has no seam argument. Even a JavaScript extra argument cannot
    // replace its pin; native-pinned must reject this known synthetic suffix.
    const handler = variant === 'native-pinned' ? Reflect.apply(editHandler, undefined, [proof, 'synthetic', cwd, syntheticSuffix])
      : syntheticEditHandlerForTest(proof, 'synthetic', cwd,
        ['short-suffix', 'long-suffix', 'missing-space', 'newline-suffix', 'cr-suffix', 'unicode-line'].includes(variant) ? suffixMutations[variant] : syntheticSuffix);
    const server = createServer(handler);

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as { port: number };
    const reminder = `<system-reminder>\nAs you answer the user's questions, you can use the following context:\n# currentDate\nToday's date is ${new Date().toISOString().slice(0, 10)}.\nIMPORTANT: this context may or may not be relevant to your tasks. You should not respond to this context unless it is highly relevant to your task.\n</system-reminder>`;
    const tools = ['Read', 'Edit'].map(name => ({ name, description: 'fixed', input_schema: { type: 'object' } }));
    const messages: any[] = [{ role: 'user', content: [{ type: 'text', text: reminder }, { type: 'text', text: editPrompt(cwd), cache_control: { type: 'ephemeral' } }] }];

    const post = async () => {
      const response = await fetch(`http://127.0.0.1:${address.port}/v1/messages?beta=true`, { method: 'POST', headers: { 'x-api-key': 'synthetic' }, body: JSON.stringify({ stream: true, tools, messages }) });

      const text = await response.text();

      if (response.status === 200) {
        const start = text.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6))).find(event => event.type === 'message_start');

        assert.equal(start.message.id, `msg_edit_${proof.requests}`);

        if (proof.requests === 2) {
          const delta = text.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6))).find(event => event.type === 'content_block_delta');

          assert.deepEqual(JSON.parse(delta.delta.partial_json), { file_path: '/tmp/edit-only/value.cjs', old_string: 'module.exports = 0;', new_string: 'module.exports = 1;', replace_all: false });
        }
      }

      return response.status;
    };

    try {
      assert.equal(await post(), 200);
      delete messages[0].content[1].cache_control;

      for (let index = 0; index < 2; index++) {
        messages.push({ role: 'assistant', content: [editCall(cwd, index)] });

        if (index === 1 && variant !== 'retained-cache') delete messages[2].content[0].cache_control;

        const content = index === 0 ? (variant === 'bare-read' ? '1\tmodule.exports = 0;' : '1\tmodule.exports = 0;\n2\t') : `The file ${variant === 'wrong-prefix-path' ? '/tmp/other' : cwd}/value.cjs has been updated successfully.${variant === 'prefix-only' ? '' : suffixMutations[variant] ?? syntheticSuffix}`;

        messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: editCall(cwd, index).id,
          content: (variant === 'wrong-read' && index === 0) || (variant === 'wrong-edit' && index === 1) ? 'wrong' : content,
          cache_control: { type: 'ephemeral' } }] });

        if (index === 1) {
          if (variant === 'extra-block') messages.at(-1).content.push({ type: 'text', text: 'extra' });

          if (variant === 'error-flag') messages.at(-1).content[0].is_error = false;

          if (variant === 'wrong-id') messages.at(-1).content[0].tool_use_id = 'other';
        }

        if ((variant === 'outer-read' && index === 0) || (variant === 'outer-edit' && index === 1)) messages.at(-1).unexpected = true;

        if (variant === 'changed-retained-result' && index === 1) messages[2].content[0].content = 'changed';

        if (variant === 'changed-retained-assistant' && index === 1) messages[1].content[0].input.file_path = '/tmp/elsewhere';

        const rejected = (index === 0 && ['wrong-read', 'outer-read', 'bare-read'].includes(variant)) ||
          (index === 1 && ['native-pinned', 'wrong-prefix-path', 'prefix-only', 'extra-block', 'error-flag', 'wrong-id', ...Object.keys(suffixMutations), 'wrong-edit', 'outer-edit', 'changed-retained-result', 'changed-retained-assistant', 'retained-cache'].includes(variant));
        const status = await post();

        if (rejected) { assert.equal(status, 400); break; }

        assert.equal(status, 200);
      }

      if (variant === 'extra') assert.equal(await post(), 400);

      assert.equal(proof.completed, variant === 'valid');
      assert.equal(proof.invalidated, variant !== 'valid');
    } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  }
});
