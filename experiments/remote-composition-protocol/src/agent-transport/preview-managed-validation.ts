import type { AnyTextAdapter } from '@tanstack/ai';
import type { SandboxDefinition } from '@tanstack/ai-sandbox';
import { isPreviewSandbox } from './preview-sandbox.js';

/** The same managed contract applies at construction, final admission and dispatch. */
export function validatePreviewManaged(input: {
  cwd: string; model: string;
  reviewer: { sandbox?: SandboxDefinition; adapter?: AnyTextAdapter; sessionId: string };
  interview: { sandbox?: SandboxDefinition; adapter?: AnyTextAdapter; sessionId: string };
}) {
  const { reviewer, interview } = input;

  if (!reviewer.sandbox && !interview.sandbox) return;

  if (!reviewer.sandbox || !interview.sandbox || reviewer.sandbox === interview.sandbox
    || reviewer.sandbox.id === interview.sandbox.id || !reviewer.adapter || !interview.adapter
    || reviewer.adapter === interview.adapter || !reviewer.sessionId || !interview.sessionId
    || reviewer.sessionId === interview.sessionId
    || [reviewer, interview].some(role => {
      const sandbox = role.sandbox!;
      const adapter = role.adapter!;
      const capabilities = sandbox.provider.capabilities();

      return !isPreviewSandbox(sandbox) || sandbox.workspace?.root !== input.cwd || sandbox.lifecycle?.reuse !== 'thread'
        || sandbox.lifecycle.destroyOnComplete !== false || !capabilities.ports || !capabilities.backgroundProcesses
        || !capabilities.killableProcesses || !capabilities.durableFilesystem
        || adapter.name !== 'opencode' || adapter.model !== input.model
        || adapter.defaultModelOptions?.sessionId !== role.sessionId || adapter.defaultModelOptions?.directory !== input.cwd;
    })) throw Error('Distinct bound managed preview adapters and sandboxes required');
}
