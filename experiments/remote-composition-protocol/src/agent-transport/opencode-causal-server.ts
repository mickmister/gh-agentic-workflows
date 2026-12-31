import { startOpencodeServerInSandbox } from '@tanstack/ai-opencode';
import type { SandboxProvider, SandboxHandle } from '@tanstack/ai-sandbox';

/** Keep sensitive environment process-scoped. No turn signal owns this server. */
export async function createCausalSandbox(provider: SandboxProvider, id: string) {
  return provider.create({ id, workspace: { source: { type: 'none' }, root: '/workspace' } });
}

export async function startCausalServer(sandbox: SandboxHandle, env: Record<string, string>) {
  return startOpencodeServerInSandbox(sandbox, { port: 4096, cwd: '/workspace', env });
}
