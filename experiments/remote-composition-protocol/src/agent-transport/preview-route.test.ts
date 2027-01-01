import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { query, type Options } from '@anthropic-ai/claude-agent-sdk';
import { opencodeText } from '@tanstack/ai-opencode';
import { createPreviewAgents, previewClaudeConversationOptions, type PreviewProvision } from './preview.js';

const id = '94e6b65a-1369-442b-8998-a298343ca791';

// Real installed SDK argument generation and protocol framing; no executable or
// native CLI starts, no ambient environment is forwarded, no inference occurs.
async function controlledSdkTurn(options: Options, expectedFlag: string) {
  let invoked = false;
  const stream = query({ prompt: 'controlled offline conversation', options: { ...options,
    env: { PATH: '/offline/bin', HOME: '/offline/home' }, pathToClaudeCodeExecutable: '/offline/not-launched',
    spawnClaudeCodeProcess(launch) {
      invoked = true;
      assert.equal(launch.cwd, '/trusted/repo');
      assert.deepEqual(launch.args.filter(arg => arg === '--model'), ['--model']);
      assert.equal(launch.args[launch.args.indexOf('--model') + 1], 'explicit-test-model');
      assert.ok(!launch.args.includes('--fallback-model'));
      assert.equal(launch.args[launch.args.indexOf(expectedFlag) + 1], id);
      assert.ok(!launch.args.includes(expectedFlag === '--session-id' ? '--resume' : '--session-id'));
      assert.ok(!launch.args.includes('--fork-session'));
      assert.ok(!launch.args.includes('--continue'));
      assert.ok(!launch.args.includes('--no-session-persistence'));
      const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(),
        killed: false, exitCode: null as number | null, kill: () => true });
      let buffer = '';
      let sent = false;

      child.stdin.on('data', chunk => {
        buffer += chunk.toString();
        let index: number;

        while ((index = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, index);

          buffer = buffer.slice(index + 1);

          if (!line) continue;

          const request = JSON.parse(line);

          if (request.type === 'control_request') child.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: request.request_id, response: {} } }) + '\n');

          if (request.type === 'user' && !sent) {
            sent = true;
            child.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: id }) + '\n');
            child.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, session_id: id, result: 'controlled' }) + '\n');
            child.stdout.end();
            child.exitCode = 0;
            child.emit('exit', 0, null);
          }
        }
      });

      return child;
    },
  } });
  const messages: unknown[] = [];

  try {
    for await (const message of stream) messages.push(message);

    assert.equal(invoked, true);
    assert.equal((messages.at(-1) as { session_id: string }).session_id, id);
  } finally {
    stream.close();
  }
}

test('installed SDK maps known UUID creation and exact continuation to distinct native flags', async () => {
  const options: Options = { cwd: '/trusted/repo', model: 'explicit-test-model', tools: [], settingSources: [] };

  await controlledSdkTurn(previewClaudeConversationOptions(options, id, 'new'), '--session-id');
  await controlledSdkTurn(previewClaudeConversationOptions(options, id, 'existing'), '--resume');
  assert.deepEqual(options, { cwd: '/trusted/repo', model: 'explicit-test-model', tools: [], settingSources: [] });
});

test('new route rejects nonexistent-ID guessing and conflicting continuation flags before dispatch', () => {
  assert.throws(() => previewClaudeConversationOptions({}, 'not-a-uuid', 'new'), /provisioning/);

  const conflicts: Options[] = [{ resume: id }, { sessionId: id }, { continue: false }, { forkSession: true },
    { resumeSessionAt: id }, { persistSession: false }, { extraArgs: { 'session-id': id } }, { extraArgs: { resume: id } }];

  for (const options of conflicts) {
    assert.throws(() => previewClaudeConversationOptions(options, id, 'new'), /provisioning/);
    assert.throws(() => previewClaudeConversationOptions(options, id, 'existing'), /provisioning/);
  }
});

test('model and fallback overrides reject main and interview provisioning before installed SDK spawn', async () => {
  const interviewId = '275516b5-9073-4ddc-875b-840ea5bedb4a';
  const conflicts: Options[] = [
    { extraArgs: { model: 'other' } },
    { extraArgs: { 'fallback-model': 'secondary' } },
    { extraArgs: { model: 'other', 'fallback-model': 'secondary' } },
    { extraArgs: { 'fallback-model': null } },
    { fallbackModel: 'secondary' },
  ];
  let spawns = 0;
  let queries = 0;
  let opens = 0;

  for (const conflict of conflicts) {
    for (const start of ['new', 'existing'] as const) {
      const options: Options = { cwd: '/trusted/repo', model: 'explicit-test-model',
        env: { PATH: '/offline/bin', HOME: '/offline/home' }, pathToClaudeCodeExecutable: '/offline/not-launched',
        spawnClaudeCodeProcess() {
          spawns++;

          throw Error('Unexpected SDK spawn: no executable may start');
        }, ...conflict,
      };

      // Exercise the routing helper used independently for both conversation
      // identities. If admission regresses, the actual SDK reaches the tripwire.
      for (const session of [id, interviewId]) {
        await assert.rejects(async () => {
          const stream = query({ prompt: 'offline admission probe',
            options: previewClaudeConversationOptions(options, session, start) });

          try {
            for await (const _message of stream) { /* no provider */ }
          } finally {
            stream.close();
          }
        }, /Conflicting Claude conversation provisioning/);
      }

      const provision: PreviewProvision = {
        isolation: 'established', cwd: '/trusted/repo',
        implementer: { sessionId: id, start, model: 'explicit-test-model', options,
          query(input) { queries++;

 return query(input); },
        },
        reviewer: { sessionId: 'externally-created-review', model: 'explicit-review-model',
          adapter: opencodeText('explicit-review-model', { directory: '/trusted/repo' }),
          host: { async open() { opens++;

 throw Error('Unexpected reviewer open'); } },
        },
        interviews: { implementerSessionId: interviewId, implementerStart: start,
          reviewerSessionId: 'externally-created-interview' },
      };

      assert.throws(() => createPreviewAgents(provision), /provisioning/);
    }
  }

  assert.equal(spawns, 0, 'neither main nor interview admission reaches native spawn');
  assert.equal(queries, 0, 'factory rejects before main/interview query dispatch');
  assert.equal(opens, 0);
});
