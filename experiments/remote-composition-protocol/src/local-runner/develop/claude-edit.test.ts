import assert from 'node:assert/strict';
import { test } from 'node:test';
import { writeFile, readFile, access } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { admitComposeArgs, composeDevelop, composeSuccessToken, runComposeParent } from './compose.js';
import { runEditTurn, editSession, editReply } from '../../agent-transport/preview-edit.js';

for (const variant of ['valid', 'edit-use-before-callback', 'shell', 'wrong-file', 'reverse', 'duplicate', 'wrong-edit', 'missing-replace-all', 'read-callback', 'missing-read', 'failed-read', 'wrong-read-id', 'wrong-read-path', 'wrong-evidence-session', 'duplicate-read', 'duplicate-read-result', 'missing-edit-result', 'missing-edit-permission', 'failed-edit', 'failed', 'failed-then-success', 'duplicate-result', 'after-result', 'duplicate-init', 'init-after-result', 'late-init', 'wrong-session', 'wrong-result-session', 'no-init', 'no-result']) {
  test(`isolated edit stream: ${variant}`, async () => {
    const init = { type: 'system', subtype: 'init', session_id: editSession };
    const result = { type: 'result', subtype: 'success', is_error: false, session_id: editSession, result: editReply, permission_denials: [] };
    const decisions: string[] = [];
    const turn = runEditTurn('/tmp/disposable-edit', async function* ({ options }) {
      if (variant !== 'no-init' && variant !== 'late-init') yield { ...init, session_id: variant === 'wrong-session' ? 'other' : editSession };

      if (variant === 'duplicate-init') yield init;

      const use = async (name: string, input: unknown) => {
        const decision = await options.canUseTool!(name, input as any, { signal: new AbortController().signal, toolUseID: 'toolu_compose_edit' });

        decisions.push(decision.behavior);
      };

      const read = { file_path: '/tmp/disposable-edit/value.cjs' };
      const edit = { ...read, old_string: 'module.exports = 0;', new_string: 'module.exports = 1;', replace_all: false };
      const assistant = (block: unknown) => ({ type: 'assistant', session_id: editSession, parent_tool_use_id: null, message: { content: [block] } });
      const readUse = assistant({ type: 'tool_use', id: 'toolu_compose_read', name: 'Read', input: variant === 'wrong-read-path' ? { file_path: '/tmp/other' } : read });
      const readResult = { type: 'user', parent_tool_use_id: null, session_id: variant === 'wrong-evidence-session' ? 'other' : editSession, message: { content: [{ type: 'tool_result', tool_use_id: variant === 'wrong-read-id' ? 'other' : 'toolu_compose_read', content: '1\tmodule.exports = 0;\n2\t', ...(variant === 'failed-read' ? { is_error: true } : {}) }] } };

      if (variant === 'reverse') { await use('Edit', edit);

 return; }

      if (variant === 'read-callback') { await use('Read', read);

 return; }

      if (variant !== 'missing-read') {
        yield readUse;

        if (variant === 'duplicate-read') yield readUse;

        yield readResult;

        if (variant === 'duplicate-read-result') yield readResult;
      }

      if (variant === 'shell') { await use('Bash', { command: 'true' });

 return; }

      if (variant === 'wrong-file') { await use('Edit', { ...edit, file_path: '/tmp/other' });

 return; }

      if (variant === 'wrong-edit') { await use('Edit', { ...edit, new_string: 'module.exports = 2;' });

 return; }

      if (variant === 'missing-replace-all') {
        const { replace_all: _omitted, ...incomplete } = edit;

        await use('Edit', incomplete);

 return;
      }

      if (variant === 'edit-use-before-callback') yield assistant({ type: 'tool_use', id: 'toolu_compose_edit', name: 'Edit', input: edit });

      if (variant !== 'missing-edit-permission') await use('Edit', edit);

      if (variant === 'duplicate') { await use('Edit', edit);

 return; }

      if (variant !== 'edit-use-before-callback') yield assistant({ type: 'tool_use', id: 'toolu_compose_edit', name: 'Edit', input: edit });

      if (variant !== 'missing-edit-result') yield { type: 'user', session_id: editSession, parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_compose_edit', content: 'successful fixture edit', ...(variant === 'failed-edit' ? { is_error: true } : {}) }] } };

      if (variant === 'no-result') return;

      if (variant === 'failed' || variant === 'failed-then-success') yield { ...result, is_error: true };

      yield { ...result, session_id: variant === 'wrong-result-session' ? 'other' : editSession };

      if (variant === 'duplicate-result') yield result;

      if (variant === 'after-result') yield { type: 'assistant', session_id: editSession };

      if (variant === 'late-init' || variant === 'init-after-result') yield init;
    }, {});

    if (variant === 'valid' || variant === 'edit-use-before-callback') await turn;
    else {
      const causes: Record<string, string> = {
        shell: 'Edit permission rejected', 'wrong-file': 'Edit permission rejected', reverse: 'Edit permission rejected', duplicate: 'Edit permission rejected', 'wrong-edit': 'Edit permission rejected', 'missing-replace-all': 'Edit permission rejected', 'read-callback': 'Edit permission rejected', 'missing-read': 'Edit permission rejected',
        'failed-read': 'Failed edit tool result', 'failed-edit': 'Failed edit tool result', 'wrong-read-id': 'Unexpected edit result order', 'wrong-read-path': 'Unexpected edit tool use', 'wrong-evidence-session': 'Edit session mismatch', 'duplicate-read': 'Unexpected edit tool use', 'duplicate-read-result': 'Unexpected edit result order', 'missing-edit-permission': 'Unexpected edit result order',
        'missing-edit-result': 'Edit settlement rejected', failed: 'Edit settlement rejected', 'failed-then-success': 'Edit settlement rejected', 'duplicate-result': 'Edit message after settlement', 'after-result': 'Edit message after settlement', 'init-after-result': 'Edit message after settlement', 'duplicate-init': 'Edit session mismatch', 'late-init': 'Edit initialization required', 'no-init': 'Edit initialization required', 'wrong-session': 'Edit session mismatch', 'wrong-result-session': 'Edit session mismatch', 'no-result': 'Edit turn unqualified',
      };

      assert.ok(causes[variant]);
      await assert.rejects(turn, { message: causes[variant] });
    }

    const denied = ['shell', 'wrong-file', 'reverse', 'wrong-edit', 'missing-replace-all', 'read-callback', 'missing-read'];
    const noCallback = ['failed-read', 'wrong-read-id', 'wrong-read-path', 'wrong-evidence-session', 'duplicate-read', 'duplicate-read-result', 'duplicate-init', 'late-init', 'wrong-session', 'no-init', 'missing-edit-permission'];

    assert.deepEqual(decisions, variant === 'duplicate' ? ['allow', 'deny'] : denied.includes(variant) ? ['deny'] : noCallback.includes(variant) ? [] : ['allow']);
  });
}

test('strict parent argument admission never falls back for invalid edit requests', async () => {
  const base = ['--parent-network-none-disposable', '120000'];

  assert.deepEqual(admitComposeArgs(base), { budget: 120000, editing: false });
  assert.deepEqual(admitComposeArgs([...base, '--claude-edit']), { budget: 120000, editing: true });
  assert.deepEqual(admitComposeArgs([...base, '--claude-resume']), { budget: 120000, editing: true });
  assert.notEqual(composeSuccessToken(false), composeSuccessToken(true));

  for (const args of [[], [base[0]], [...base, '--claud-edit'], [...base, ''], [...base, '--claude-edit', 'extra'], [base[0], '0'], [base[0], '1.5'], [base[0], 'Infinity'], [base[0], ' 120000'], ['other', base[1]]]) {
    assert.throws(() => admitComposeArgs(args), /Invalid compose arguments/);
    // Actual entrypoint must reject before container checks, imports or Git effects.
    await assert.rejects(runComposeParent(args), /Invalid compose arguments/);
  }
});

test('positive controlled edit traverses verified commit, actual Changes, checked candidate, revise and no integration', async () => {
  const stages: string[] = [];
  let submitted = '';
  let disposableCwd = '';
  let reviewed = false;
  const outcome = await composeDevelop({
    async edit(input) {
      disposableCwd = input.work.cwd;
      assert.match(input.task, /Read and Edit/);
      assert.equal(await readFile(`${input.work.cwd}/value.cjs`, 'utf8'), 'module.exports = 0;\n');
      await writeFile(`${input.work.cwd}/value.cjs`, 'module.exports = 1;\n');
    },
    async implement(input, changes) {
      submitted = changes.changes[0].commits[0];
      const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { cwd: input.work.cwd, encoding: 'utf8' }).trim();

      assert.equal(git('rev-parse', 'HEAD'), submitted);
      assert.equal(git('show', `${submitted}:value.cjs`), 'module.exports = 1;');
      assert.equal(git('show', '-s', '--format=%s'), 'Claude edits fixed fixture; host verifies and commits');
      assert.equal(git('diff-tree', '--no-commit-id', '--name-only', '-r', submitted), 'value.cjs');

      return changes;
    },
    async review(input) {
      assert.equal(input.check.ok, true);
      assert.notEqual(input.candidate.commit, input.candidate.work.base);
      assert.ok(submitted);
      assert.deepEqual(input.candidate.changes.changes[0].commits, [submitted]);
      assert.equal(input.check.commit, input.candidate.commit);
      reviewed = true;

      return { decision: 'revise', commit: input.candidate.commit, feedback: 'fixed revise' };
    },
  }, (stage, count) => { if (count === 1) stages.push(stage); });

  await assert.rejects(access(disposableCwd));
  assert.equal(reviewed, true);
  assert.deepEqual(outcome, { status: 'blocked', integrations: 0, interviews: 'unqualified', authorship: 'native Claude edit' });
  assert.ok(stages.includes('exact-file-diff'));
  assert.ok(stages.includes('native-authored-change'));
  assert.ok(stages.includes('checked-candidate'));
  assert.ok(stages.includes('main-blocked'));
  assert.ok(!stages.includes('trusted-change'));
});

test('composition rejects absent, extra-file and wrong-content edits before typed submission', async () => {
  for (const variant of ['absent', 'extra', 'wrong']) {
    let submissions = 0;
    let reviews = 0;

    await assert.rejects(composeDevelop({
      async edit(input) {
        if (variant !== 'absent') await writeFile(`${input.work.cwd}/value.cjs`, variant === 'wrong' ? 'module.exports = 2;\n' : 'module.exports = 1;\n');

        if (variant === 'extra') await writeFile(`${input.work.cwd}/extra.txt`, 'unexpected');
      },
      async implement(_input, changes) { submissions++;

 return changes; },
      async review(input) { reviews++;

 return { decision: 'revise', commit: input.candidate.commit, feedback: 'fixed' }; },
    }), /Composition not qualified/);
    assert.equal(submissions, 0);
    assert.equal(reviews, 0);
  }
});
