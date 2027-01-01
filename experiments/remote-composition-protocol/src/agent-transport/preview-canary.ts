import { installedOpencodeClient } from './opencode-sdk-client.js';

type Role = 'reviewer' | 'interview';
export type CanaryLifecycle = {
  start(role: Role, generation: 0 | 1): Promise<{ baseUrl: string; stop(): Promise<void> }>;
};
type Result<T> = { data?: T; response: Response };
type Client = { session: {
  create(options: unknown): Promise<Result<{ id: string; directory: string; parentID?: string }>>;
  get(options: unknown): Promise<Result<{ id: string; directory: string; parentID?: string }>>;
  messages(options: unknown): Promise<Result<unknown[]>>;
} };

/** Credential-free empty-history check. Starts are explicit parent capabilities;
 * no prompts, replacement sessions, allocation retries or history payload output. */
export async function checkPreviewRestart(directory: string, lifecycle: CanaryLifecycle, signal: AbortSignal) {
  if (!directory.startsWith('/')) throw Error('Absolute trusted directory required');

  const createClient = await installedOpencodeClient();
  const ids = new Set<string>();
  const results: { role: Role; sessionId: string; directory: string; historyCount: number }[] = [];

  for (const role of ['reviewer', 'interview'] as const) {
    let id: string | undefined;

    for (const generation of [0, 1] as const) {
      signal.throwIfAborted();
      const server = await lifecycle.start(role, generation);

      try {
        const url = new URL(server.baseUrl);

        if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password
          || url.pathname !== '/' || url.search || url.hash) throw Error('Loopback server required');

        const client = createClient({ baseUrl: server.baseUrl }) as unknown as Client;
        const common = { query: { directory }, signal, redirect: 'error', throwOnError: true };

        if (generation === 0) {
          const created = await client.session.create({ ...common, body: { title: `preview restart ${role}` } });

          if (!created.response.ok || typeof created.data?.id !== 'string' || !created.data.id.trim() || created.data.directory !== directory || created.data.parentID !== undefined
            || ids.has(created.data.id)) throw Error('Invalid independent allocation');

          id = created.data.id;
          ids.add(id);
        }

        const path = { id };
        const found = await client.session.get({ ...common, path });

        if (!found.response.ok || found.data?.id !== id || found.data?.directory !== directory
          || found.data?.parentID !== undefined) throw Error('Restart identity or directory mismatch');

        const history = await client.session.messages({ ...common, path });

        if (!history.response.ok || !Array.isArray(history.data) || history.data.length !== 0) throw Error('Expected unchanged empty history');

        signal.throwIfAborted();
      } finally {
        // A failed/uncertain stop prevents the next start and any success report.
        await server.stop();
      }

      signal.throwIfAborted();
    }

    results.push({ role, sessionId: id!, directory, historyCount: 0 });
  }

  signal.throwIfAborted();

  return results;
}
