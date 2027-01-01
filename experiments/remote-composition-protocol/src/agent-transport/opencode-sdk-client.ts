import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { NativeAbortClient } from './opencode-native-boundary.js';

/** Resolve the transitive dependency's public export, not a private implementation. */
export async function installedOpencodeClient(): Promise<(options: {
  baseUrl: string; headers?: Record<string, string>; fetch?: typeof fetch;
}) => NativeSdkClient> {
  const search = createRequire(import.meta.resolve('@tanstack/ai-opencode')).resolve.paths('@opencode-ai/sdk')!;

  for (const root of search) {
    let text: string;

    try { text = await readFile(resolve(root, '@opencode-ai/sdk/package.json'), 'utf8'); } catch { continue; }

    const metadata = JSON.parse(text);

    if (metadata.version !== '1.19.6') throw Error('Unexpected SDK version');

    const entry = metadata.exports['./client'].import;
    const sdk = await import(pathToFileURL(resolve(root, '@opencode-ai/sdk', entry)).href);

    return sdk.createOpencodeClient;
  }

  throw Error('Public SDK export unavailable');
}

// Minimal structural view of the public SDK operations used by this measurement.
export type NativeSdkClient = NativeAbortClient & {
  session: {
    create(options: { body: { title: string }; redirect: 'error' }): Promise<{ data?: { id: string }; response: Response }>;
    promptAsync(options: { path: { id: string }; body: {
      messageID: string; model: { providerID: string; modelID: string };
      parts: { type: 'text'; text: string }[];
    }; redirect: 'error' }): Promise<{ response: Response; error?: unknown }>;
  };
  event: { subscribe(options: { signal: AbortSignal; redirect: 'error'; sseMaxRetryAttempts: number;
    onSseError: () => void }): Promise<{ stream: AsyncGenerator<unknown> }> };
};
