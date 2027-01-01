import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runEditTurn, editSession, editReply } from './preview-edit.js';

// Independent fixture: do not derive expected calls/results from production helpers.
const read = { type: 'tool_use', id: 'toolu_compose_read', name: 'Read', input: { file_path: '/tmp/receipt/value.cjs' } };
const edit = { type: 'tool_use', id: 'toolu_compose_edit', name: 'Edit', input: { file_path: '/tmp/receipt/value.cjs', old_string: 'module.exports = 0;', new_string: 'module.exports = 1;', replace_all: false } };
const cases = ['valid-before', 'valid-after', 'wrong-callback-id', 'subagent', 'nested-read-use', 'nested-read-result', 'missing-parent', 'nested-edit-use', 'nested-edit-result', 'wrong-content', 'terminal-denial', 'missing-denials', 'missing-session'] as const;

for (const variant of cases) {
  test(`receipt binding: ${variant}`, async () => {
    const decisions: string[] = [];
    const turn = runEditTurn('/tmp/receipt', async function* ({ options }) {
      yield { type: 'system', subtype: 'init', session_id: editSession };
      const message = (type: string, block: unknown, parent: unknown = null) => ({ type, session_id: editSession, parent_tool_use_id: parent, message: { content: [block] } });

      yield { ...message('assistant', read, variant === 'nested-read-use' ? 'other' : null), ...(variant === 'missing-session' ? { session_id: undefined } : {}), ...(variant === 'missing-parent' ? { parent_tool_use_id: undefined } : {}) };
      yield message('user', { type: 'tool_result', tool_use_id: read.id, content: variant === 'wrong-content' ? 'different contents' : '1\tmodule.exports = 0;\n2\t' }, variant === 'nested-read-result' ? 'other' : null);

      if (variant === 'valid-after') yield message('assistant', edit);

      const decision = await options.canUseTool!('Edit', edit.input, { signal: new AbortController().signal,
        toolUseID: variant === 'wrong-callback-id' ? 'other' : edit.id, ...(variant === 'subagent' ? { agentID: 'nested-agent' } : {}) });

      decisions.push(decision.behavior);

      if (variant !== 'valid-after') yield message('assistant', edit, variant === 'nested-edit-use' ? 'other' : null);

      yield message('user', { type: 'tool_result', tool_use_id: edit.id, content: 'successful fixture edit' }, variant === 'nested-edit-result' ? 'other' : null);
      yield { type: 'result', subtype: 'success', is_error: false, result: editReply, session_id: editSession,
        ...(variant === 'missing-denials' ? {} : { permission_denials: variant === 'terminal-denial' ? [{ tool_name: 'Edit', tool_use_id: edit.id, tool_input: edit.input }] : [] }) };
    }, {});
    const expectedError = variant.includes('nested') || variant === 'missing-parent' ? 'Edit evidence parent mismatch'
      : variant === 'missing-session' ? 'Edit session mismatch'
      : variant === 'wrong-content' ? 'Edit Read content mismatch'
      : variant === 'wrong-callback-id' || variant === 'subagent' ? 'Edit permission rejected'
      : 'Edit terminal permission denials';

    if (variant.startsWith('valid')) await turn;
    else await assert.rejects(turn, { message: expectedError });

    // These checks run OUTSIDE the generator and cannot become accepted rejections.
    assert.deepEqual(decisions, ['nested-read-use', 'nested-read-result', 'missing-parent', 'missing-session', 'wrong-content'].includes(variant) ? []
      : variant === 'wrong-callback-id' || variant === 'subagent' ? ['deny'] : ['allow']);
  });
}
