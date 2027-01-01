import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { once } from 'node:events';
import { bounded } from './local-lifecycle.ts';

/** Actual production loopback bridge; no alternate MCP protocol implementation. */
export async function serveLocalHttp(host: { fetch(request: Request, connection: { remoteAddress?: string }): Promise<Response> }, port: number) {
  let closing = false;
  const server = createServer(async (req, res) => {
    const abort = new AbortController();
    const requestBudget = setTimeout(() => abort.abort(Error('HTTP request lifetime exhausted')), 60000);

    res.once('close', () => { clearTimeout(requestBudget);

      if (!res.writableFinished) abort.abort(Error('HTTP peer disconnected')); });

    try {
      const expected = `127.0.0.1:${(server.address() as { port: number }).port}`;

      if (closing) { res.writeHead(503); res.end();

        return; }

      if (req.url !== '/mcp' || req.headers.host !== expected || !['127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) { res.writeHead(404); res.end();

        return; }

      // Browser-origin use is deliberately unsupported for this local product.
      if (req.headers.origin) { res.writeHead(403); res.end();

        return; }

      const headers = new Headers();

      for (const [key, value] of Object.entries(req.headers)) if (value) headers.set(key, Array.isArray(value) ? value.join(',') : value);
      const request = new Request(`http://${expected}/mcp`, { method: req.method, headers, signal: abort.signal,
        ...(['GET', 'HEAD'].includes(req.method ?? 'GET') ? {} : { body: Readable.toWeb(req) as ReadableStream, duplex: 'half' }) } as RequestInit);
      const response = await bounded(host.fetch(request, { remoteAddress: req.socket.remoteAddress }), abort.signal);

      res.writeHead(response.status, Object.fromEntries(response.headers));

      if (response.body) {
        const reader = response.body.getReader();

        try { while (true) { const item = await bounded(reader.read(), abort.signal);

            if (item.done) break;

          if (!res.write(item.value)) await once(res, 'drain', { signal: abort.signal }); } }
        finally { void reader.cancel().catch(() => {}); }
      }

      res.end();
    } catch { if (!res.headersSent) res.writeHead(503);

      res.end(); }
    finally { clearTimeout(requestBudget); }
  });

  server.headersTimeout = 5000; server.requestTimeout = 10000; server.keepAliveTimeout = 1000;
  await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(port, '127.0.0.1', ok); });

  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`,
    async close(budgetMs = 5000) {
      closing = true;
      const stopped = new Promise<void>(ok => server.close(() => ok()));

      try { await bounded(stopped, AbortSignal.timeout(budgetMs));

        return { socketsClosed: true }; }
      catch { server.closeAllConnections();

        return { socketsClosed: false, forced: true }; }
    } };
}
