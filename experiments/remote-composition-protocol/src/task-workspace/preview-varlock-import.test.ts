import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';

const cwd = fileURLToPath(new URL('../../', import.meta.url));
const run = promisify(execFile);
const source = 'import { probePreviewVarlock } from "./src/task-workspace/preview-varlock.ts"; console.log(typeof probePreviewVarlock);';

test('existing baseline tsx eval import remains usable without implementation-only dependencies', async () => {
  // Matches the existing no-tools/Read parent instructions; import only, no probe.
  const result = await run('./node_modules/.bin/tsx', ['--eval', source + '\n' +
    'if (Object.keys(require.cache).some(p => /claude-agent-sdk|ai-opencode|preview-implement/.test(p))) throw Error("Implementation dependency leaked into baseline");'], { cwd, timeout: 15000 });

  assert.equal(result.stdout.trim(), 'function');
});

test('documented ESM implementation parent invocation imports successfully without executing probe', async () => {
  const readme = await readFile(new URL('../agent-transport/preview-implement-README.md', import.meta.url), 'utf8');

  assert.ok(readme.includes('node --import tsx/esm --input-type=module --eval'));
  const result = await run(process.execPath, ['--import', 'tsx/esm', '--input-type=module', '--eval', source], { cwd, timeout: 15000 });

  assert.equal(result.stdout.trim(), 'function');
});
