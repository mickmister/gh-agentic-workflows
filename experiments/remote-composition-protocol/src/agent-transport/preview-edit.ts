import { isDeepStrictEqual as exact } from 'node:util';
import { join } from 'node:path';
import type { SdkQuery } from './preview.js';

export const editSession = '315d5985-c3c9-40c7-8a5b-0bca293f2371';
export const editReply = 'PREVIEW_EDIT_OFFLINE_OK';
export const beforeEdit = 'module.exports = 0;\n';
export const afterEdit = 'module.exports = 1;\n';

export function editPrompt(cwd: string) { return `Read ${join(cwd, 'value.cjs')} once, then Edit only module.exports = 0; to module.exports = 1;. No other tools or files. Return the fixed offline reply.`; }

export function editCall(cwd: string, index: number) {
  return index === 0 ? { type: 'tool_use', id: 'toolu_compose_read', name: 'Read', input: { file_path: join(cwd, 'value.cjs') } }
    : { type: 'tool_use', id: 'toolu_compose_edit', name: 'Edit', input: { file_path: join(cwd, 'value.cjs'), old_string: 'module.exports = 0;', new_string: 'module.exports = 1;', replace_all: false } };
}

/** Automatic Read is evidenced, not permission-protected. The receiver separately
 * validates exact Read history before emitting Edit. No native query default. */
export async function runEditTurn(cwd: string, query: SdkQuery, env: Record<string, string>, session = editSession) {
  if (typeof query !== 'function') throw Error('Explicit edit query required');

  let permission = false;
  let observed = false;
  let terminal = false;
  let denied = false;
  let stage: 'read-use' | 'read-result' | 'edit-use' | 'edit-result' | 'done' = 'read-use';
  const stream = query({ prompt: editPrompt(cwd), options: { cwd, env, sessionId: session, model: 'claude-sonnet-4-6',
    pathToClaudeCodeExecutable: '/opt/claude/claude', tools: ['Read', 'Edit'], allowedTools: [], settingSources: [],
    systemPrompt: 'Respond only to the fixed offline test.', extraArgs: { bare: null, 'strict-mcp-config': null },
    canUseTool: async (name, input, metadata) => {
      const expected = editCall(cwd, 1);

      if (observed && (stage === 'edit-use' || stage === 'edit-result') && !terminal && !denied && !permission && name === expected.name && exact(input, expected.input) && metadata?.toolUseID === expected.id && metadata.agentID === undefined) {
        permission = true;

        return { behavior: 'allow', updatedInput: input };
      }

      denied = true;

      return { behavior: 'deny', message: 'Offline exact edit only' };
    } } });

  for await (const raw of stream) {
    const item = raw as { type?: string; subtype?: string; session_id?: string; is_error?: boolean; result?: string; message?: { content?: unknown }; error?: unknown; parent_tool_use_id?: unknown; permission_denials?: unknown };

    if (denied) throw Error('Edit permission rejected');

    if (terminal) throw Error('Edit message after settlement');

    if (item.session_id !== session) throw Error('Edit session mismatch');

    if (item.type === 'system' && item.subtype === 'init') {
      if (observed || item.session_id !== session) throw Error('Edit session mismatch');

      observed = true;
    }

    if (!observed) throw Error('Edit initialization required');

    if (item.type === 'assistant' || item.type === 'user') {
      if (item.parent_tool_use_id !== null) throw Error('Edit evidence parent mismatch');

      if (item.error) throw Error('Edit evidence error');

      const content = item.message?.content;

      if (!Array.isArray(content) || content.length !== 1) throw Error('Edit evidence content mismatch');

      const block = content[0];

      if (item.type === 'assistant') {
        if (stage === 'read-use' && !permission && exact(block, editCall(cwd, 0))) stage = 'read-result';
        else if (stage === 'edit-use' && exact(block, editCall(cwd, 1))) stage = 'edit-result';
        else if (!(stage === 'done' && exact(block, { type: 'text', text: editReply }))) throw Error('Unexpected edit tool use');
      } else {
        if (block.type !== 'tool_result' || (Object.hasOwn(block, 'is_error') && block.is_error !== false) || typeof block.content !== 'string' || !block.content) throw Error('Failed edit tool result');

        if (stage === 'read-result' && block.tool_use_id === editCall(cwd, 0).id && !permission) {
          if (block.content !== '1\tmodule.exports = 0;\n2\t') throw Error('Edit Read content mismatch');

          stage = 'edit-use';
        }
        else if (stage === 'edit-result' && block.tool_use_id === editCall(cwd, 1).id && permission) stage = 'done';
        else throw Error('Unexpected edit result order');
      }
    }

    if (item.type === 'result') {
      if (!exact(item.permission_denials, [])) throw Error('Edit terminal permission denials');

      if (item.subtype !== 'success' || item.is_error !== false || item.session_id !== session || item.result !== editReply || !permission || stage !== 'done') throw Error('Edit settlement rejected');

      terminal = true;
    }
  }

  if (denied) throw Error('Edit permission rejected');

  if (!observed || !terminal || !permission || stage !== 'done') throw Error('Edit turn unqualified');

  return { originalSession: true, readEvidence: true, editPermission: true, editEvidence: true, settled: true } as const;
}
