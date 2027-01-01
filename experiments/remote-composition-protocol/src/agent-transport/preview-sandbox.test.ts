import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InMemorySandboxInstanceStore, type SandboxProvider } from '@tanstack/ai-sandbox';
import { definePreviewSandbox } from './preview-sandbox.js';

test('public acquisition retains resume, restoration and cleanup bindings captured at definition construction', async () => {
  for (const stage of ['resume', 'restore'] as const) {
    const calls: string[] = [];
    const provider: SandboxProvider = {
      name: `parent-${stage}`,
      capabilities: () => ({ fs: true, exec: true, env: true, ports: true, backgroundProcesses: true, writableStdin: true,
        killableProcesses: true, snapshots: true, networkPolicy: false, durableFilesystem: true, fork: false }),
      async create() { throw Error('No creation permitted'); },
      async resume() {
        assert.equal(this, provider);
        calls.push('resume');

        if (stage === 'resume') throw Error('Original resume tripwire');

        return null;
      },
      async restoreSnapshot() { assert.equal(this, provider); calls.push('restore');

 throw Error('Original restore tripwire'); },
      async destroy() { assert.equal(this, provider); calls.push('destroy'); },
      async deleteSnapshot() { assert.equal(this, provider); calls.push('delete'); },
    };
    const definition = definePreviewSandbox({ id: `durable-${stage}`, provider,
      lifecycle: { reuse: 'thread', destroyOnComplete: false } });
    const store = new InMemorySandboxInstanceStore();
    const context = { threadId: 'controlled-thread', runId: 'controlled-run', store };
    const key = definition.key(context);

    await store.upsert({ key, provider: provider.name, providerSandboxId: 'stored-resource', latestSnapshotId: 'stored-snapshot',
      threadId: context.threadId, updatedAt: Date.now() });
    const operation = definition.ensure(context);

    const forbidden = async (): Promise<never> => { throw Error('Substituted capability'); };

    provider.resume = forbidden;
    provider.restoreSnapshot = forbidden;
    provider.destroy = forbidden;
    provider.deleteSnapshot = forbidden;
    await assert.rejects(operation, stage === 'resume' ? /Original resume tripwire/ : /Original restore tripwire/);
    assert.deepEqual(calls, stage === 'resume' ? ['resume'] : ['resume', 'restore']);
    await definition.destroy(context);
    assert.ok(calls.includes('destroy'), 'cleanup retains original capability too');
    assert.ok(calls.includes('delete'));
    assert.equal(await store.get(key), null);
  }
});
