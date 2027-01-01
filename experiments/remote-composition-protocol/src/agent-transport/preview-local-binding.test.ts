import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { previewLocalProvider } from './preview-local.js';
import { previewComposeLaunch } from './preview-compose.js';

test('native authority cannot be fabricated and input mutation cannot retarget captured launch boundary', async () => {
  const root = await mkdtemp(join(tmpdir(), 'preview-binding-'));

  try {
    let original = 0;
    let replacements = 0;
    const input = { root, home: `${root}-home`, binary: '/usr/local/bin/opencode', signal: new AbortController().signal,
      admission: {}, evidence() {}, startAdmission() { original++; } };
    const provider = previewLocalProvider(input);

    input.binary = '/unapproved'; input.home = '/unapproved'; input.root = '/unapproved';

    input.startAdmission = () => { replacements++; };

    const handle = await provider.create({ id: 'bound' });

    await assert.rejects(handle.process.spawn('opencode serve --hostname=127.0.0.1 --port=4096',
      { cwd: root, signal: input.signal }), /Verified parent admission/);
    assert.equal(original, 1); assert.equal(replacements, 0);
    await assert.rejects(handle.process.spawn('opencode serve --hostname=127.0.0.1 --port=4096',
      { cwd: root, signal: input.signal }), /Single-use/);
    await provider.cleanup();
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('expired qualification signal cannot qualify intentional cancellation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'preview-deadline-'));

  try {
    const controller = new AbortController();
    const deadline = new AbortController();
    let starts = 0;

    await assert.rejects(previewComposeLaunch({ root, home: `${root}-home`, binary: '/usr/local/bin/opencode',
      signal: controller.signal, verificationSignal: deadline.signal, evidence() {}, startAdmission() {
        starts++; controller.abort(); deadline.abort();

 throw Error('Controlled cancellation');
      } }));
    assert.equal(starts, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});
