import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile, access, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { completeComposeSession, reportResumeQualification } from './compose.js';

test('session lifecycle gates success on removal and original deadline, including failure cleanup', async () => {
  for (const variant of ['success', 'work-failure', 'cleanup-failure', 'deadline']) {
    const root = await mkdtemp(join(tmpdir(), 'compose-lifecycle-'));
    const events: string[] = [];

    try {
      const run = completeComposeSession(root, async () => {
        await writeFile(join(root, 'private-fixture'), 'controlled');
        events.push('work');

        if (variant === 'work-failure') throw Error('controlled work failure');

        return 'result';
      }, () => {
        events.push('deadline');

        if (variant === 'deadline') throw Error('Parent deadline exceeded');
      }, () => { events.push('success'); }, async path => {
        events.push('cleanup');

        if (variant === 'cleanup-failure') throw Error('controlled cleanup failure');

        await rm(path, { recursive: true });
        await assert.rejects(access(path), { code: 'ENOENT' });
      });

      if (variant === 'success') assert.equal(await run, 'result');
      else await assert.rejects(run, { message: variant === 'work-failure' ? 'controlled work failure' : variant === 'cleanup-failure' ? 'controlled cleanup failure' : 'Parent deadline exceeded' });

      assert.deepEqual(events, variant === 'success' ? ['work', 'cleanup', 'deadline', 'success'] : variant === 'deadline' ? ['work', 'cleanup', 'deadline'] : ['work', 'cleanup']);

      if (variant !== 'cleanup-failure') await assert.rejects(access(root), { code: 'ENOENT' });
    } finally { await rm(root, { recursive: true, force: true }); }
  }
});

test('resumed diagnostic flags include zeros before failed qualification without payloads', () => {
  for (const accepted of [false, true]) {
    const reports: unknown[] = [];

    reportResumeQualification({ substitution: 'unobserved', implementProof: { firstAccepted: accepted, acknowledgement: false, replySent: false, invalidated: true } }, (stage, count) => reports.push({ stage, count }));
    assert.deepEqual(reports, [
      { stage: 'resume-first-request-exact', count: accepted ? 1 : 0 },
      { stage: 'resume-acknowledgement-exact', count: 0 },
      { stage: 'original-session-retained-history', count: 0 },
    ]);
  }
});
