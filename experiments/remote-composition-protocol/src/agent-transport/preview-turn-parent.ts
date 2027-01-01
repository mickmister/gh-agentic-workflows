import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { createHarnessHost } from '@tanstack/ai-harness';
import { memoryPersistence } from '@tanstack/ai-persistence';
import { admitPreviewLocal, previewLocalProvider } from './preview-local.js';
import { previewCanaryEnvironment } from './preview-canary-environment.js';
import { installedOpencodeClient } from './opencode-sdk-client.js';
import { definePreviewSandbox } from './preview-sandbox.js';
import { previewManagedReviewer } from './preview-managed.js';
import { createPreviewAgents } from './preview.js';
import { previewTurnFixture, previewTurnCommit, previewTurnResult, previewTurnRun, turnContract } from './preview-turn-fixture.js';

type Reply<T> = { response: Response; data?: T };
type Identity = { id: string; directory: string; parentID?: string };
type Client = { session: {
  create(options: unknown): Promise<Reply<Identity>>;
  get(options: unknown): Promise<Reply<Identity>>;
  messages(options: unknown): Promise<Reply<unknown[]>>;
} };

/** Parent only: no import side effects, raw output or alternative engine. */
export async function runPreviewTurn(args: string[], input?: Parameters<ReturnType<typeof createPreviewAgents>['review']>[0]) {
  const contract = input ? turnContract(input.candidate.work.runId, input.candidate.commit, input.round) : turnContract();
  let settled: Awaited<ReturnType<ReturnType<typeof createPreviewAgents>['review']>> | undefined;
  const admission = admitPreviewLocal(args[0] ?? '');
  const budget = Number(args[1]);

  if (!Number.isSafeInteger(budget) || budget <= 0) throw Error('Parent deadline required');

  const signal = AbortSignal.timeout(budget);

  const report = (stage: string, count: number) => { process.stderr.write(JSON.stringify({ stage, count }) + '\n'); };

  const base = await mkdtemp('/canary/turn-');
  const root = input?.candidate.work.cwd ?? `${base}/workspace`;

  if (!input) await mkdir(root);

  const homes = { reviewer: `${base}/reviewer`, interview: `${base}/interview` };

  for (const home of Object.values(homes)) for (const suffix of ['', '/config', '/data', '/cache', '/state']) await mkdir(home + suffix);
  const version = await promisify(execFile)('/usr/local/bin/opencode', ['--version'],
    { cwd: root, env: previewCanaryEnvironment(homes.reviewer), signal, timeout: budget });

  if (version.stdout.trim() !== '1.19.6') throw Error('Pinned version required');

  report('version', 1);
  const createClient = await installedOpencodeClient();
  const common = { query: { directory: root }, signal, redirect: 'error', throwOnError: true };
  const providers: ReturnType<typeof previewLocalProvider>[] = [];

  const local = (home: string, fixtureEndpoint?: string) => {
    const provider = previewLocalProvider({ root, home, binary: '/usr/local/bin/opencode', signal, admission, fixtureEndpoint,
      startAdmission: () => { signal.throwIfAborted(); }, evidence(stage, status) {
        // Map only fixed statuses to fixed stage/count diagnostics.
        if (status === 'failed') report(`native-${stage}-failed`, 1);

        if (status === 'ok') report(`native-${stage}`, 1);
      } });

    providers.push(provider);

 return provider;
  };

  const inspect = async (role: keyof typeof homes, original?: string, populated = false) => {
    const provider = local(homes[role]);

    try {
      const handle = await provider.create({ id: `inspect-${role}` });

      await handle.process.spawn('opencode serve --hostname=127.0.0.1 --port=4096', { cwd: root, signal });
      const client = createClient({ baseUrl: 'http://127.0.0.1:4096' }) as unknown as Client;
      let id = original;

      if (!id) {
        const created = await client.session.create({ ...common, body: { title: `offline ${role}` } });

        if (created.response.status !== 200 || typeof created.data?.id !== 'string' || !created.data.id.trim()) throw Error('Allocation failed');

        id = created.data.id;
      }

      const path = { id };
      const found = await client.session.get({ ...common, path });

      if (found.response.status !== 200 || found.data?.id !== id || found.data.directory !== root || found.data.parentID !== undefined) throw Error('Original identity required');

      const history = await client.session.messages({ ...common, path });

      if (history.response.status !== 200 || !Array.isArray(history.data) || (populated ? history.data.length === 0 : history.data.length !== 0)) throw Error('Original history required');

      if (populated) verifyPreviewTurnHistory(history.data, id, contract);

      signal.throwIfAborted();
      report(populated ? 'reviewer-history' : `${role}-empty-history`, history.data.length);

      return id;
    } finally { await provider.cleanup(); }
  };

  let fixture: Awaited<ReturnType<typeof previewTurnFixture>> | undefined;
  let host: ReturnType<typeof createHarnessHost> | undefined;

  try {
    const reviewerId = await inspect('reviewer');
    const interviewId = await inspect('interview');

    if (reviewerId === interviewId) throw Error('Independent identities required');

    fixture = await previewTurnFixture(reviewerId, signal, report, contract);
    const reviewerProvider = local(homes.reviewer, fixture.url);
    const interviewProvider = local(homes.interview);
    const sandbox = (id: string, provider: ReturnType<typeof local>) => definePreviewSandbox({ id, provider, fileEvents: false,
      workspace: { root, source: { type: 'none' } }, lifecycle: { reuse: 'thread', snapshot: 'none', destroyOnComplete: false } });

    host = createHarnessHost({ persistence: memoryPersistence(), logger: { debug() {}, info() {}, warn() {}, error() {} } });
    const managed = previewManagedReviewer({ hostname: '127.0.0.1', cwd: root, model: 'fixture/synthetic', host,
      reviewer: { sessionId: reviewerId, sandbox: sandbox('offline-reviewer', reviewerProvider) },
      interview: { sessionId: interviewId, sandbox: sandbox('offline-interview', interviewProvider) },
      evidence: { isolation: 'parent network-none disposable', nativeHistoryAvailable: 'original SDK allocations verified', interviewNativeToolsDenied: 'deny-all config; not invoked' } });
    const agents = createPreviewAgents({ isolation: 'established', cwd: root, ...managed,
      implementer: { sessionId: 'unused-implementer', model: 'unused', options: {}, query(): never { throw Error('No implementer'); } },
      interviews: { ...managed.interviews, implementerSessionId: 'unused-interview' } });
    const work = { runId: previewTurnRun, cwd: root, repo: '/synthetic', base: 'a'.repeat(40) };
    const result = await agents.review(input ?? { candidate: { work, commit: previewTurnCommit,
      changes: { taskId: work.runId, changes: [{ repo: work.repo, base: work.base, commits: [previewTurnCommit] }] } },
      check: { ok: true, commit: previewTurnCommit, summary: 'fixed synthetic check' }, task: 'Fixed offline reviewer qualification only', round: 0 }, signal);

    if (JSON.stringify(result) !== JSON.stringify(contract.result)) throw Error('Exact settled revise required');

    settled = result;

    report('settled-review', 1);
    await reviewerProvider.cleanup();
    await interviewProvider.cleanup();
    await host.close(); host = undefined;
    await fixture.finalize();
    report('fixture-closed-receipt', 1);
    await inspect('reviewer', reviewerId, true);
    await inspect('interview', interviewId);
    signal.throwIfAborted();
  } finally {
    // Attempt every cleanup; any failure prevents the success token.
    const results = await Promise.allSettled(providers.map(provider => provider.cleanup()));
    const tail = await Promise.allSettled([host?.close(), fixture?.close()]);

    if ([...results, ...tail].some(result => result.status === 'rejected')) throw Error('Turn cleanup failed');

    if (input) await rm(base, { recursive: true, force: true });
  }

  await fixture!.finalize();
  signal.throwIfAborted();
  await rm(base, { recursive: true, force: true });

  if (!input) process.stdout.write('preview-turn:revise-history-cleanup-ok\n');

  return settled!;
}

/** Synthetic history only. Never emit native messages or session identifiers. */
export function verifyPreviewTurnHistory(history: unknown[], sessionId: string, contract = turnContract()) {
  const messages = history as { info?: { id?: string; role?: string; sessionID?: string; error?: unknown }; parts?: { id?: string; sessionID?: string; messageID?: string; callID?: string; type?: string; tool?: string; state?: { status?: string; input?: unknown; output?: string } }[] }[];

  if (!messages.some(message => message.info?.role === 'user') || messages.some(message => message.info?.error || message.info?.sessionID !== sessionId)) throw Error('Successful populated history required');

  const tools = messages.flatMap(message => (message.parts ?? []).filter(part => part.type === 'tool').map(part => ({ message, part })));

  if (tools.length !== 1) throw Error('Original completed submission required');

  const { message, part } = tools[0];
  const validId = (id: unknown): id is string => typeof id === 'string' && id.trim().length > 0;

  if (message.info?.role !== 'assistant' || !validId(message.info.id) || !validId(part.id)
    || messages.filter(item => item.info?.id === message.info!.id).length !== 1
    || part.sessionID !== sessionId || part.messageID !== message.info.id || part.callID !== 'call_preview_review'
    || part.tool !== 'tanstack_submit_review' || part.state?.status !== 'completed'
    || part.state.output !== JSON.stringify({ accepted: true })) throw Error('Original completed submission required');

  const input = part.state.input as Record<string, unknown>;
  const { result, ...envelope } = input ?? {};
  const checked = contract.binding.parse(envelope);

  if (checked.sessionId !== sessionId || JSON.stringify(result) !== JSON.stringify(contract.result)) throw Error('Original bound input required');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runPreviewTurn(process.argv.slice(2)).catch(() => { process.stderr.write('preview-turn:failed\n'); process.exitCode = 1; });
}
