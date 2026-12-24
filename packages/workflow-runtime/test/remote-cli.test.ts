import { test } from 'node:test';
import assert from 'node:assert/strict';
import { remoteCli } from '../src/remote-cli.ts';
import { readFile } from 'node:fs/promises';

test('maintained CLI is a thin shared-service projection and rejects invalid operations before effects', async () => {
  await assert.rejects(remoteCli(['dispatch-admission', 'unused'], {}), /Usage/);
  const cli = await readFile(new URL('../src/remote-cli.ts', import.meta.url), 'utf8');

  assert.match(cli, /return invokeContextual/); assert.doesNotMatch(cli, /workflow-remote-admit|execFile|fetch\(/);
  const mcp = await readFile(new URL('../src/remote-stdio-main.ts', import.meta.url), 'utf8');

  assert.match(mcp, /contextualRemote\(raw, env, cwd, fetcher, undefined, signal\)/);
  assert.match(mcp, /startContextualStdio\(raw, env, undefined, undefined, signal\)/);
  assert.doesNotMatch(mcp, /workflow-remote-admit|execFile|fetch\(/);
});
