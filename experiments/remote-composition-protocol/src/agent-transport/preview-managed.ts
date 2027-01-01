import { isAbsolute } from 'node:path';
import { opencodeText } from '@tanstack/ai-opencode';
import type { SandboxDefinition } from '@tanstack/ai-sandbox';
import type { PreviewProvision } from './preview.js';
import { validatePreviewManaged } from './preview-managed-validation.js';

/** Parent-owned durable native histories must already exist in these resources.
 * This composition does not allocate sessions, start processes or grant isolation. */
export function previewManagedReviewer(input: {
  hostname?: '127.0.0.1'; cwd: string; model: string; host: PreviewProvision['reviewer']['host'];
  reviewer: { sessionId: string; sandbox: SandboxDefinition };
  interview: { sessionId: string; sandbox: SandboxDefinition };
  evidence: { isolation: string; nativeHistoryAvailable: string; interviewNativeToolsDenied: string };
}) {
  if (!input.evidence?.isolation?.trim() || !input.evidence.nativeHistoryAvailable?.trim()
    || !input.evidence.interviewNativeToolsDenied?.trim() || !/^[^/\s]+\/[^\s]+$/.test(input.model)
    || !input.reviewer.sessionId || !input.interview.sessionId || input.reviewer.sessionId === input.interview.sessionId
    || !input.host?.open || !isAbsolute(input.cwd)
    || !input.reviewer.sandbox || !input.interview.sandbox) throw Error('Explicit managed preview provisioning required');

  const adapter = (sessionId: string) => opencodeText(input.model, {
    ...(input.hostname ? { hostname: input.hostname } : {}), directory: input.cwd, defaultModelOptions: { sessionId, directory: input.cwd },
    onPermissionRequest: request => request.type === 'submit_review' || request.type === 'tanstack_submit_review' ? 'once' : 'reject',
  });
  const reviewerAdapter = opencodeText(input.model, { ...(input.hostname ? { hostname: input.hostname } : {}), directory: input.cwd,
    defaultModelOptions: { sessionId: input.interview.sessionId, directory: input.cwd }, onPermissionRequest: () => 'reject' });

  const result = {
    reviewer: { sessionId: input.reviewer.sessionId, model: input.model, directory: input.cwd,
      adapter: adapter(input.reviewer.sessionId), sandbox: input.reviewer.sandbox, host: input.host },
    interviews: { reviewerSessionId: input.interview.sessionId, reviewerAdapter, reviewerSandbox: input.interview.sandbox },
  };

  validatePreviewManaged({ cwd: input.cwd, model: input.model, reviewer: result.reviewer,
    interview: { sessionId: result.interviews.reviewerSessionId, adapter: reviewerAdapter, sandbox: input.interview.sandbox } });

  return result;
}
