import { createHarnessHost } from '@tanstack/ai-harness';
import { memoryPersistence } from '@tanstack/ai-persistence';
import { previewManagedReviewer } from './preview-managed.js';
import { definePreviewSandbox } from './preview-sandbox.js';
import { createPreviewAgents } from './preview.js';
import { previewLocalProvider } from './preview-local.js';

/** Shared real acquisition path. No implementer, interview or bridge tool is
 * dispatched before the launch-only port tripwire cancels this review. */
export async function previewComposeLaunch(input: Parameters<typeof previewLocalProvider>[0] & { verificationSignal?: AbortSignal }) {
  let loggedErrors = 0;
  const host = createHarnessHost({ persistence: memoryPersistence(),
    logger: { debug() {}, info() {}, warn() {}, error() { loggedErrors++; } } });
  const verificationSignal = input.verificationSignal ?? new AbortController().signal;
  const provider = previewLocalProvider(input);
  const sandbox = (id: string) => definePreviewSandbox({ id, provider, fileEvents: false,
    workspace: { root: input.root, source: { type: 'none' }, skills: [
      { kind: 'file', path: 'bootstrap.txt', content: 'synthetic bootstrap only' },
    ] }, lifecycle: { reuse: 'thread', snapshot: 'none', destroyOnComplete: false } });
  const reviewer = sandbox('local-review');
  const interview = sandbox('local-interview');
  const managed = previewManagedReviewer({ hostname: '127.0.0.1', cwd: input.root, model: 'fixture/synthetic', host,
    reviewer: { sessionId: 'launch-only-unused-review', sandbox: reviewer },
    interview: { sessionId: 'launch-only-unused-interview', sandbox: interview },
    evidence: { isolation: 'parent launch probe only', nativeHistoryAvailable: 'no session operation permitted', interviewNativeToolsDenied: 'not invoked' } });
  const agents = createPreviewAgents({ isolation: 'established', cwd: input.root, ...managed,
    implementer: { sessionId: 'unused', model: 'unused', options: {}, query(): never { throw Error('No implementer'); } },
    interviews: { ...managed.interviews, implementerSessionId: 'unused-interview' } });
  const sha = 'a'.repeat(40);
  const work = { runId: 'local-probe', cwd: input.root, repo: '/synthetic', base: sha };
  const request = { candidate: { work, commit: sha, changes: { taskId: work.runId, changes: [{ repo: work.repo, base: sha, commits: [sha] }] } },
    check: { ok: true, commit: sha, summary: 'synthetic' }, task: 'launch only', round: 0 };

  try {
    let failure: unknown;

    try { await agents.review(request, input.signal); } catch (error) { failure = error; }

    if (!(failure instanceof Error)) throw Error('Expected launch boundary refusal');

    let poisoned = false;

    try { await agents.review({ ...request, round: 1 }, verificationSignal); } catch (error) {
      poisoned = error instanceof Error && /Unexpected preview operation/.test(error.message);
    }

    if (!poisoned || !loggedErrors) throw Error('Expected poisoned review');

    verificationSignal.throwIfAborted();

    return failure;
  } finally {
    try { await provider.cleanup(); }
    finally { await host.close(); }
  }
}
