import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { provisionPreviewOpenCode } from './preview-opencode.js';
import { opencodeText } from '@tanstack/ai-opencode';
import { createPreviewAgents, type PreviewProvision } from './preview.js';
import { createHarnessHost } from '@tanstack/ai-harness';
import { memoryPersistence } from '@tanstack/ai-persistence';

async function fixture(mode = 'ok') {
  const requests: { method: string; path: string; directory: string | null; body: unknown }[] = [];
  let creates = 0;
  const server = createServer(async (req, res) => {
    let body = '';

    for await (const chunk of req) body += chunk;

    const url = new URL(req.url!, 'http://127.0.0.1');

    requests.push({ method: req.method!, path: url.pathname, directory: url.searchParams.get('directory'), body: body ? JSON.parse(body) : null });

    if (mode === 'error') { res.writeHead(500).end('{}');

 return; }

    if (mode === 'redirect') { res.writeHead(302, { location: '/elsewhere' }).end();

 return; }

    const creating = req.method === 'POST';

    if (creating) creates++;

    const id = creating ? (mode === 'duplicate' ? 'same' : `server-${creates}`) : decodeURIComponent(url.pathname.slice('/session/'.length));
    const session = { id: mode === 'identity' && !creating ? 'replacement' : id,
      directory: mode === 'directory' ? '/wrong' : '/trusted/repo', ...(mode === 'parent' ? { parentID: 'inherited' } : {}) };

    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(session));
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const input = { baseUrl, directory: '/trusted/repo', model: 'provider/explicit-model',
    evidence: { isolation: 'synthetic caller isolation assertion', interviewNativeToolsDenied: 'synthetic caller deny-all assertion' },
    host: { baseUrl, directory: '/trusted/repo', model: 'provider/explicit-model', async open(): Promise<never> { throw Error('No agents in fixture'); } },
  };

  return { input, requests, close: async () => { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); } };
}

test('real Harness and installed adapter cannot attach allocated endpoint without required sandbox capability', async () => {
  const f = await fixture();
  const host = createHarnessHost({ persistence: memoryPersistence() });

  try {
    const allocated = await provisionPreviewOpenCode({ ...f.input,
      host: { ...f.input.host, open: host.open.bind(host) } }, new AbortController().signal);
    const adapter = allocated.reviewer.adapter;
    // Keep the actual instance, method and native implementation; the wrapper
    // records entry only. No synthetic sandbox, spawn, port or host response.
    const nativeChatStream = adapter.chatStream;
    let adapterEntries = 0;

    adapter.chatStream = function (options) {
      adapterEntries++;

      return nativeChatStream.call(this, options);
    };

    const agents = createPreviewAgents({ isolation: 'established', cwd: '/trusted/repo',
      implementer: { sessionId: 'external-claude', model: 'explicit-claude', options: {}, query() { throw Error('No Claude execution'); } },
      reviewer: allocated.reviewer, interviews: { ...allocated.interviews, implementerSessionId: 'external-interview' } });
    const sha = 'a'.repeat(40);
    const work = { runId: 'real-harness-blocker', cwd: '/trusted/repo', repo: '/synthetic/repo', base: sha };
    const request = { candidate: { work, commit: sha,
      changes: { taskId: work.runId, changes: [{ repo: work.repo, base: sha, commits: [sha] }] } },
      check: { ok: true, commit: sha, summary: 'synthetic' }, task: 'review exact tree', round: 0 };

    await assert.rejects(agents.review(request, new AbortController().signal), /requires capability.*sandbox/i);
    assert.equal(adapterEntries, 0, 'real chat capability validation rejects before native adapter stream entry');
    // Also enter the unmodified native generator directly: bypassing Harness
    // validation does not provide an endpoint-attachment route either.
    const nativeChunks = [];
    const nativeErrors: string[] = [];

    {
      const stream = nativeChatStream.call(adapter, {
        model: adapter.model, logger: { errors(message: string) { nativeErrors.push(message); } },
        messages: [], runId: 'direct-entry-probe', threadId: 'direct-entry-probe',
        modelOptions: { sessionId: allocated.reviewer.sessionId, directory: work.cwd },
      // Deliberately omit capabilities; only the error logger is used.
      } as unknown as Parameters<typeof nativeChatStream>[0]);

      for await (const chunk of stream) nativeChunks.push(chunk);
    }

    assert.deepEqual(nativeErrors, ['opencode.chatStream fatal']);
    assert.equal(nativeChunks.length, 1);
    assert.equal(nativeChunks[0].type, 'RUN_ERROR');
    assert.match((nativeChunks[0] as { message: string }).message, /requires a sandbox/);
    assert.equal(f.requests.length, 4, 'only SDK allocation/read-back: no prompt, event subscription or replacement session');
    await assert.rejects(agents.review({ ...request, round: 1 }, new AbortController().signal));
    assert.equal(f.requests.length, 4, 'failed admission is not replayed as continuation');
  } finally { await host.close(); await f.close(); }
});

test('installed public SDK creates and reads back independent server-selected sessions with exact directory', async () => {
  const f = await fixture();

  try {
    const result = await provisionPreviewOpenCode(f.input, new AbortController().signal);

    assert.deepEqual(f.requests, [
      { method: 'POST', path: '/session', directory: '/trusted/repo', body: { title: 'preview independent reviewer' } },
      { method: 'GET', path: '/session/server-1', directory: '/trusted/repo', body: null },
      { method: 'POST', path: '/session', directory: '/trusted/repo', body: { title: 'preview tool-free retrospective' } },
      { method: 'GET', path: '/session/server-2', directory: '/trusted/repo', body: null },
    ]);
    assert.equal(result.reviewer.sessionId, 'server-1');
    assert.equal(result.interviews.reviewerSessionId, 'server-2');
    assert.notEqual(result.reviewer.host, f.input.host);
    assert.equal(result.reviewer.host.baseUrl, f.input.host.baseUrl);
    assert.equal(Object.isFrozen(result.reviewer.host), true);
    assert.equal(result.reviewer.adapter.name, 'opencode');
    assert.equal(result.reviewer.adapter.model, f.input.model);
    assert.equal(result.interviews.reviewerAdapter.model, f.input.model);
    assert.notEqual(result.reviewer.adapter, result.interviews.reviewerAdapter);
    assert.deepEqual(result.reviewer.adapter.defaultModelOptions, { sessionId: 'server-1', directory: '/trusted/repo' });
    assert.deepEqual(result.interviews.reviewerAdapter.defaultModelOptions, { sessionId: 'server-2', directory: '/trusted/repo' });
    assert.deepEqual(result.binding, { baseUrl: f.input.baseUrl, directory: '/trusted/repo', model: f.input.model });
  } finally { await f.close(); }
});

test('immediate caller mutation cannot retarget SDK allocation or either host opening capability', async () => {
  const original = await fixture();
  const replacement = await fixture();

  try {
    const baseUrl = original.input.baseUrl;
    const owner = original.input.host;
    let opens = 0;
    let replacements = 0;

    owner.open = async function () {
      assert.equal(this, owner, 'captured method retains its original receiver');
      opens++;

      throw Error('Original controlled host');
    };

    const pending = provisionPreviewOpenCode(original.input, new AbortController().signal);

    // No await: mutate during public SDK resolution, before the first HTTP call.
    original.input.baseUrl = replacement.input.baseUrl;
    original.input.directory = '/mutated/workspace';
    original.input.model = 'other/model';
    original.input.evidence.isolation = '';
    original.input.evidence.interviewNativeToolsDenied = '';

    owner.open = async () => { replacements++;

 throw Error('Replaced original method'); };

    owner.directory = '/mutated/host';
    original.input.host = replacement.input.host;
    const allocated = await pending;

    assert.equal(original.requests.length, 4);
    assert.equal(replacement.requests.length, 0);
    assert.deepEqual(original.requests.map(request => [request.method, request.path, request.directory]), [
      ['POST', '/session', '/trusted/repo'], ['GET', '/session/server-1', '/trusted/repo'],
      ['POST', '/session', '/trusted/repo'], ['GET', '/session/server-2', '/trusted/repo'],
    ]);
    assert.deepEqual(allocated.binding, { baseUrl, directory: '/trusted/repo', model: 'provider/explicit-model' });
    assert.equal(allocated.reviewer.host.baseUrl, baseUrl);
    assert.equal(allocated.reviewer.host.directory, '/trusted/repo');
    assert.equal(allocated.reviewer.host.model, 'provider/explicit-model');
    assert.equal(allocated.reviewer.adapter.model, 'provider/explicit-model');
    assert.equal(allocated.interviews.reviewerAdapter.model, 'provider/explicit-model');
    assert.deepEqual(allocated.reviewer.adapter.defaultModelOptions, { sessionId: 'server-1', directory: '/trusted/repo' });
    assert.deepEqual(allocated.interviews.reviewerAdapter.defaultModelOptions, { sessionId: 'server-2', directory: '/trusted/repo' });
    const agents = createPreviewAgents({ isolation: 'established', cwd: '/trusted/repo',
      implementer: { sessionId: 'external-claude', model: 'explicit-claude', options: {}, query() { throw Error('No Claude launch'); } },
      reviewer: allocated.reviewer, interviews: { ...allocated.interviews, implementerSessionId: 'external-interview' } });
    const sha = 'a'.repeat(40);
    const work = { runId: 'snapshot-run', cwd: '/trusted/repo', repo: '/synthetic/repo', base: sha };

    await assert.rejects(agents.review({ candidate: { work, commit: sha,
      changes: { taskId: work.runId, changes: [{ repo: work.repo, base: sha, commits: [sha] }] } },
      check: { ok: true, commit: sha, summary: 'synthetic' }, task: 'review', round: 0 }, new AbortController().signal), /Original controlled host/);
    await assert.rejects(agents.interview({ runId: work.runId, cwd: work.cwd, role: 'reviewer' }, new AbortController().signal), /Original controlled host/);
    assert.equal(opens, 2, 'both main and interview use the captured capability');
    assert.equal(replacements, 0);
  } finally { await original.close(); await replacement.close(); }
});

test('actual SDK allocation binds both preview roles to the trusted workspace before any dispatch', async () => {
  const f = await fixture();
  let opens = 0;
  let queries = 0;

  try {
    const allocated = await provisionPreviewOpenCode(f.input, new AbortController().signal);
    const provision: PreviewProvision = {
      isolation: 'established', cwd: '/trusted/repo',
      implementer: { sessionId: 'external-claude', model: 'explicit-claude', options: {},
        query() { queries++;

 throw Error('Unexpected implementer dispatch'); } },
      reviewer: { ...allocated.reviewer, host: { async open(harness) {
        opens++;
        assert.equal(harness.adapter, allocated.reviewer.adapter);

        throw Error('Controlled matching workspace open');
      } } },
      interviews: { ...allocated.interviews, implementerSessionId: 'external-claude-interview' },
    };

    assert.equal(provision.reviewer.directory, '/trusted/repo');
    const wrongInterview = opencodeText(f.input.model, { directory: '/other/workspace',
      defaultModelOptions: { sessionId: allocated.interviews.reviewerSessionId, directory: '/other/workspace' } });
    const wrongReview = opencodeText(f.input.model, { directory: '/other/workspace',
      defaultModelOptions: { sessionId: allocated.reviewer.sessionId, directory: '/other/workspace' } });
    const mismatches: PreviewProvision[] = [
      { ...provision, cwd: '/other/workspace' },
      { ...provision, interviews: { ...provision.interviews, reviewerAdapter: wrongInterview } },
      { ...provision, reviewer: { ...provision.reviewer, adapter: wrongReview } },
      // The allocation declaration cannot be edited to hide stale adapters.
      { ...provision, cwd: '/other/workspace', reviewer: { ...provision.reviewer, directory: '/other/workspace' } },
    ];

    for (const mismatch of mismatches) assert.throws(() => createPreviewAgents(mismatch), /directory/);

    assert.equal(opens, 0, 'directory mismatch rejects before reviewer or interview Harness open');
    assert.equal(queries, 0, 'directory mismatch rejects before implementer dispatch');
    const agents = createPreviewAgents(provision);
    const sha = 'a'.repeat(40);
    const work = { runId: 'directory-run', cwd: provision.cwd, repo: '/synthetic/repo', base: sha };

    await assert.rejects(agents.review({ candidate: { work, commit: sha,
      changes: { taskId: work.runId, changes: [{ repo: work.repo, base: sha, commits: [sha] }] } },
      check: { ok: true, commit: sha, summary: 'synthetic check' }, task: 'review', round: 0 }, new AbortController().signal),
    /Controlled matching workspace open/);
    assert.equal(opens, 1, 'matching allocation reaches only the controlled Harness seam');
    assert.equal(queries, 0);
    assert.equal(f.requests.length, 4, 'handoff does not retry allocations');
  } finally { await f.close(); }
});

test('creation, identity, directory and independence failures stop without retry', async () => {
  for (const mode of ['error', 'redirect', 'identity', 'directory', 'parent', 'duplicate']) {
    const f = await fixture(mode);

    try {
      await assert.rejects(provisionPreviewOpenCode(f.input, new AbortController().signal));
      assert.equal(f.requests.length, mode === 'duplicate' ? 3 : mode === 'identity' ? 2 : 1, mode);
    } finally { await f.close(); }
  }
});

test('missing external evidence, mismatched host binding and cancellation reject before HTTP', async () => {
  const f = await fixture();

  try {
    const invalid = [
      { ...f.input, evidence: { ...f.input.evidence, isolation: '' } },
      { ...f.input, evidence: { ...f.input.evidence, interviewNativeToolsDenied: '' } },
      ...['baseUrl', 'directory', 'model'].map(key => ({ ...f.input, host: { ...f.input.host, [key]: 'wrong' } })),
      { ...f.input, baseUrl: 'https://external.invalid' },
      { ...f.input, directory: 'relative' }, { ...f.input, model: 'implicit' },
    ];

    for (const input of invalid) await assert.rejects(provisionPreviewOpenCode(input, new AbortController().signal));

    await assert.rejects(provisionPreviewOpenCode(f.input, AbortSignal.abort()));
    assert.equal(f.requests.length, 0);
  } finally { await f.close(); }
});
