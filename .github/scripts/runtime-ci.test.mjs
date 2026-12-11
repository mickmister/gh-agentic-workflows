import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('runtime Python suite bootstraps pinned pnpm for the real offline cache proof', () => {
  const root = new URL('../../', import.meta.url);
  const workflow = readFileSync(new URL('.github/workflows/runtime-ci.yml', root), 'utf8');
  assert.equal(JSON.parse(readFileSync(new URL('package.json', root), 'utf8')).packageManager, 'pnpm@12.18.0');
  // This suite runs before any application install. Use only Node built-ins to
  // guard the actual checked-in step order, not a mirrored mock proof algorithm.
  assert.match(workflow, /- uses: actions\/setup-node@[^\n]+\n\s+with:\n\s+node-version: '22'\n\s+- uses: pnpm\/action-setup@b906affcce14559ad1aafd4ab0e942779e9f58b1\n\s+with:\n\s+run_install: false\n\s+- run: node --test \.github\/scripts\/\*\.test\.mjs \.github\/scripts\/test_\*\.mjs\n\s+- run: python3 -m unittest discover -s \.github\/scripts -p 'test_\*\.py'/);
  assert.equal(workflow.match(/pnpm\/action-setup@/g)?.length, 1);
});
