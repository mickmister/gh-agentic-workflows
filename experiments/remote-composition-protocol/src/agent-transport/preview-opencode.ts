import { isAbsolute } from 'node:path';
import { opencodeText } from '@tanstack/ai-opencode';
import { installedOpencodeClient } from './opencode-sdk-client.js';
import type { PreviewProvision } from './preview.js';

type Binding = { baseUrl: string; directory: string; model: string };
export type PreviewOpenCodeProvision = Binding & {
  /** External trusted evidence references, not containment implemented here. */
  evidence: { isolation: string; interviewNativeToolsDenied: string };
  /** Caller must route BOTH adapters to this already running server through
   * Harness sandbox capabilities. The adapter has no public baseUrl option. */
  host: Binding & { open: PreviewProvision['reviewer']['host']['open'] };
};

type Session = { id: string; directory: string; parentID?: string };
type SessionClient = { session: {
  create(options: { body: { title: string }; query: { directory: string }; redirect: 'error'; throwOnError: true; signal: AbortSignal }): Promise<{ data?: Session; response: Response }>;
  get(options: { path: { id: string }; query: { directory: string }; redirect: 'error'; throwOnError: true; signal: AbortSignal }): Promise<{ data?: Session; response: Response }>;
} };

/** Allocate two empty sessions only. No prompts, process launch, config mutation,
 * permission grants or retries. Partial allocation is intentionally not replayed
 * or deleted: the caller owns server lifetime and uncertain side-effect cleanup. */
export async function provisionPreviewOpenCode(source: PreviewOpenCodeProvision, signal: AbortSignal) {
  // Capture once before any await: caller mutation must not retarget allocation
  // or replace the returned opening capability after admission. Binding the
  // captured method preserves its original receiver (including private state).
  const owner = source.host;
  const open = owner.open;
  const input = Object.freeze({
    baseUrl: source.baseUrl, directory: source.directory, model: source.model,
    evidence: Object.freeze({ isolation: source.evidence?.isolation,
      interviewNativeToolsDenied: source.evidence?.interviewNativeToolsDenied }),
    host: Object.freeze({ baseUrl: owner.baseUrl, directory: owner.directory, model: owner.model,
      open: typeof open === 'function' ? open.bind(owner) : open }),
  });
  const url = new URL(input.baseUrl);

  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname)
    || url.username || url.password || url.search || url.hash || url.pathname !== '/'
    || !isAbsolute(input.directory) || !/^[^/\s]+\/[^\s]+$/.test(input.model)
    || !input.evidence?.isolation?.trim() || !input.evidence.interviewNativeToolsDenied?.trim()
    || input.host.baseUrl !== input.baseUrl || input.host.directory !== input.directory || input.host.model !== input.model
    || typeof input.host.open !== 'function') throw Error('Explicit isolated OpenCode server binding required');

  signal.throwIfAborted();
  const createClient = await installedOpencodeClient();
  const client = createClient({ baseUrl: input.baseUrl }) as unknown as SessionClient;
  const ids = new Set<string>();

  const allocate = async (title: string) => {
    signal.throwIfAborted();
    const created = await client.session.create({ body: { title }, query: { directory: input.directory }, redirect: 'error', throwOnError: true, signal });
    const session = created.data;

    if (!created.response.ok || !session || typeof session.id !== 'string' || !session.id.trim()
      || session.directory !== input.directory || session.parentID !== undefined || ids.has(session.id)) throw Error('Invalid OpenCode session creation');

    ids.add(session.id);
    signal.throwIfAborted();
    const verified = await client.session.get({ path: { id: session.id }, query: { directory: input.directory }, redirect: 'error', throwOnError: true, signal });

    if (!verified.response.ok || verified.data?.id !== session.id || verified.data.directory !== input.directory
      || verified.data.parentID !== undefined) throw Error('OpenCode session identity mismatch');

    signal.throwIfAborted();

    return session.id;
  };

  const sessionId = await allocate('preview independent reviewer');
  const reviewerSessionId = await allocate('preview tool-free retrospective');
  const config = { directory: input.directory, onPermissionRequest: async () => 'reject' as const };
  const adapter = opencodeText(input.model, { ...config, defaultModelOptions: { sessionId, directory: input.directory } });
  const reviewerAdapter = opencodeText(input.model, { ...config, defaultModelOptions: { sessionId: reviewerSessionId, directory: input.directory } });

  return {
    reviewer: { sessionId, model: input.model, directory: input.directory, adapter, host: input.host },
    interviews: { reviewerSessionId, reviewerAdapter },
    binding: Object.freeze({ baseUrl: input.baseUrl, directory: input.directory, model: input.model }),
  };
}
