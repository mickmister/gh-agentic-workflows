import assert from 'node:assert/strict';
import { test } from 'node:test';
import { opencodeText } from '@tanstack/ai-opencode';
import { createHarnessHost } from '@tanstack/ai-harness';
import { memoryPersistence } from '@tanstack/ai-persistence';
import { defineSandbox, SandboxCapability, ToolBridgeProvisionerCapability, type SandboxProvider } from '@tanstack/ai-sandbox';
import { createPreviewAgents, type PreviewProvision } from './preview.js';
import { previewManagedReviewer } from './preview-managed.js';
import { definePreviewSandbox } from './preview-sandbox.js';

test('managed composition uses public withSandbox in real Harness and fails closed at parent resource boundary', async () => {
  const creates: string[] = [];
  let portsAvailable = true;
  const provider: SandboxProvider = {
    name: 'parent-tripwire',
    capabilities: () => ({ fs: true, exec: true, env: true, ports: portsAvailable, backgroundProcesses: true, writableStdin: true,
      killableProcesses: true, snapshots: false, networkPolicy: false, durableFilesystem: true, fork: false }),
    async create(input) {
      assert.equal(this, provider, 'bound provider method preserves original receiver');
      creates.push(input.id ?? 'provider-generated');

      throw Error('Parent resource tripwire: no handle or process');
    },
    async resume() { throw Error('No silent resume'); }, async destroy() {},
  };
  const sandbox = (id: string) => definePreviewSandbox({ id, provider, workspace: { root: '/trusted/repo', source: { type: 'none' } },
    lifecycle: { reuse: 'thread', snapshot: 'none', destroyOnComplete: false }, fileEvents: false });
  const reviewer = sandbox('review-resource');
  const interview = sandbox('interview-resource');
  const host = createHarnessHost({ persistence: memoryPersistence() });
  const threads: string[] = [];
  const inspectedHost = { open: (async (harness, options) => {
    threads.push(options.threadId);
    const provided = harness.middleware?.flatMap(middleware => middleware.provides ?? []) ?? [];

    assert.ok(provided.includes(SandboxCapability));
    assert.equal(harness.adapter, harness.name === 'preview-reviewer' ? managed.reviewer.adapter : managed.interviews.reviewerAdapter,
      'post-admission configuration changes cannot substitute either adapter');

    if (harness.name === 'preview-reviewer') {
      assert.ok(provided.includes(ToolBridgeProvisionerCapability), 'real review bridge is context-bound');
      assert.deepEqual(harness.tools?.map(tool => tool.name), ['submit_review']);
    } else {
      assert.deepEqual(harness.tools, []);
      assert.ok(!provided.includes(ToolBridgeProvisionerCapability), 'interview supplies no host tool bridge');
    }

    return host.open(harness, options);
  }) as typeof host.open };
  const managed = previewManagedReviewer({ cwd: '/trusted/repo', model: 'provider/exact', host: inspectedHost,
    reviewer: { sessionId: 'persisted-review', sandbox: reviewer }, interview: { sessionId: 'persisted-interview', sandbox: interview },
    evidence: { isolation: 'parent assertion', nativeHistoryAvailable: 'parent durable history assertion', interviewNativeToolsDenied: 'parent deny-all assertion' } });
  const provision = { isolation: 'established' as const, cwd: '/trusted/repo', ...managed,
    implementer: { sessionId: 'claude', model: 'exact-claude', options: {}, query(): never { throw Error('No Claude'); } },
    interviews: { ...managed.interviews, implementerSessionId: 'claude-interview' } };

  try {
    assert.equal(managed.reviewer.adapter.model, 'provider/exact');
    assert.deepEqual(managed.reviewer.adapter.defaultModelOptions, { sessionId: 'persisted-review', directory: '/trusted/repo' });
    assert.deepEqual(managed.interviews.reviewerAdapter.defaultModelOptions, { sessionId: 'persisted-interview', directory: '/trusted/repo' });
    assert.throws(() => createPreviewAgents({ ...provision, interviews: { ...provision.interviews, reviewerSandbox: undefined } }), /sandboxes/);
    assert.throws(() => createPreviewAgents({ ...provision, interviews: { ...provision.interviews, reviewerSandbox: reviewer } }), /sandboxes/);
    let queryCalls = 0;

    provision.implementer.query = () => {
      queryCalls++;

      throw Error('No Claude');
    };

    const noPorts = definePreviewSandbox({ id: 'no-ports', provider: { ...provider,
      capabilities: () => ({ ...provider.capabilities(), ports: false }) },
      workspace: { root: provision.cwd, source: { type: 'none' } },
      lifecycle: { reuse: 'thread', destroyOnComplete: false } });
    const invalid: PreviewProvision[] = [
      { ...provision, reviewer: { ...provision.reviewer, sandbox: defineSandbox({ id: 'mutable-original', provider,
        workspace: { root: provision.cwd, source: { type: 'none' } }, lifecycle: { reuse: 'thread', destroyOnComplete: false } }) } },
      { ...provision, interviews: { ...provision.interviews, reviewerAdapter: undefined } },
      { ...provision, interviews: { ...provision.interviews, reviewerAdapter: provision.reviewer.adapter } },
      { ...provision, interviews: { ...provision.interviews, reviewerSessionId: 'changed-interview' } },
      { ...provision, interviews: { ...provision.interviews, reviewerSandbox: noPorts } },
      { ...provision, reviewer: { ...provision.reviewer, sandbox: noPorts } },
      { ...provision, reviewer: { ...provision.reviewer, sessionId: 'changed-review' } },
      { ...provision, interviews: { ...provision.interviews, reviewerAdapter: opencodeText('provider/exact', {
        defaultModelOptions: { sessionId: provision.interviews.reviewerSessionId, directory: '/wrong' } }) } },
      { ...provision, reviewer: { ...provision.reviewer, adapter: opencodeText('provider/exact', {
        defaultModelOptions: { sessionId: provision.reviewer.sessionId, directory: '/wrong' } }) } },
      { ...provision, interviews: { ...provision.interviews, reviewerAdapter: opencodeText('provider/other', {
        defaultModelOptions: { sessionId: provision.interviews.reviewerSessionId, directory: provision.cwd } }) } },
      { ...provision, reviewer: { ...provision.reviewer, adapter: opencodeText('provider/other', {
        defaultModelOptions: { sessionId: provision.reviewer.sessionId, directory: provision.cwd } }) } },
    ];

    for (const configuration of invalid) assert.throws(() => createPreviewAgents(configuration), /managed|Explicit isolated/);

    assert.equal(queryCalls, 0);
    assert.deepEqual(threads, [], 'all invalid assemblies reject before host.open');
    assert.deepEqual(creates, [], 'all invalid assemblies reject before provider acquisition');
    const agents = createPreviewAgents(provision);
    const originalInterviewAdapter = provision.interviews.reviewerAdapter;

    // Replace caller-owned assembly AFTER admission. The captured definitions and
    // adapter must still reach the real Harness, rather than these replacements.
    provision.interviews.reviewerAdapter = provision.reviewer.adapter;
    provision.interviews.reviewerSandbox = noPorts;
    provision.interviews.reviewerSessionId = 'changed-after-admission';
    provision.reviewer = { ...provision.reviewer, sandbox: noPorts };
    // The host inspector uses the original helper result as its identity oracle.
    assert.equal(managed.interviews.reviewerAdapter, originalInterviewAdapter);
    const sha = 'a'.repeat(40);
    const work = { runId: 'managed-run', cwd: provision.cwd, repo: '/synthetic/repo', base: sha };
    const request = { candidate: { work, commit: sha, changes: { taskId: work.runId, changes: [{ repo: work.repo, base: sha, commits: [sha] }] } },
      check: { ok: true, commit: sha, summary: 'synthetic' }, task: 'review', round: 0 };

    const defaults = originalInterviewAdapter.defaultModelOptions!;

    Object.assign(defaults, { sessionId: 'mutated-adapter-default' });
    await assert.rejects(agents.implement({ work, task: 'implement', round: 0, feedback: '' }, new AbortController().signal), /managed/);
    await assert.rejects(agents.review(request, new AbortController().signal), /managed/);
    await assert.rejects(agents.interview({ runId: work.runId, role: 'reviewer', cwd: work.cwd }, new AbortController().signal), /managed/);
    assert.equal(queryCalls, 0);
    assert.deepEqual(threads, [], 'mutated public bindings reject before opening any Harness');
    assert.deepEqual(creates, []);
    Object.assign(defaults, { sessionId: 'persisted-interview' });
    portsAvailable = false;
    await assert.rejects(agents.implement({ work, task: 'implement', round: 0, feedback: '' }, new AbortController().signal), /managed/);
    await assert.rejects(agents.review(request, new AbortController().signal), /managed/);
    await assert.rejects(agents.interview({ runId: work.runId, role: 'reviewer', cwd: work.cwd }, new AbortController().signal), /managed/);
    assert.deepEqual(threads, [], 'revoked provider capability rejects before dispatch');
    assert.deepEqual(creates, []);
    portsAvailable = true;
    const originalCapabilities = provider.capabilities;

    provider.capabilities = () => ({ ...originalCapabilities(), ports: false });
    assert.equal(reviewer.provider.capabilities().ports, true, 'construction retains original capability-reporting method');
    assert.equal(Reflect.set(reviewer.provider, 'create', async () => { throw Error('unexpected'); }), false);
    assert.equal(Reflect.set(reviewer, 'provider', provider), false);
    provider.capabilities = originalCapabilities;
    const originalCreate = provider.create;
    let replacements = 0;

    const replacement: typeof provider.create = async () => { replacements++;

 throw Error('Replacement must never run'); };

    const reviewPromise = agents.review(request, new AbortController().signal);

    provider.create = replacement;

    provider.resume = async () => { replacements++;

 throw Error('Replacement resume'); };

    provider.restoreSnapshot = async () => { replacements++;

 throw Error('Replacement restore'); };

    await assert.rejects(reviewPromise, /Parent resource tripwire/);
    assert.equal(replacements, 0, 'immediate post-invocation replacement cannot affect actual acquisition');
    assert.equal(creates.length, 1, 'withSandbox actually reaches provider, not missing-capability validation');
    await assert.rejects(agents.review({ ...request, round: 1 }, new AbortController().signal));
    assert.equal(creates.length, 1, 'failed resource provisioning is not replayed');
    provider.create = originalCreate;
    const interviewPromise = agents.interview({ runId: work.runId, role: 'reviewer', cwd: work.cwd }, new AbortController().signal);

    provider.create = replacement;
    await assert.rejects(interviewPromise, /Parent resource tripwire/);
    assert.equal(replacements, 0, 'interview acquisition also retains its construction-time capability');
    assert.equal(creates.length, 2, 'interview independently provisions its own public sandbox resource');
    assert.notEqual(creates[0], creates[1]);
    assert.deepEqual(threads, [JSON.stringify([work.runId, 'reviewer']), JSON.stringify([work.runId, 'reviewer', 'interview'])]);
  } finally { await host.close(); }
});
