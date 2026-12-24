import { createServer } from 'node:http';
import { open, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

const root = process.argv[2];

await mkdir(join(root, 'requests'), { recursive: true, mode: 0o700 });
let accepting = true;
const server = createServer(async (request, response) => {
  if (request.url === '/health') { response.writeHead(accepting ? 200 : 503).end('ready');

    return; }

  if (!accepting || request.method !== 'POST' || !['/v1/traces', '/v1/logs', '/v1/metrics'].includes(request.url ?? '')) { response.writeHead(404).end();

    return; }

  const id = randomUUID(), file = await open(join(root, 'requests', id + '.body'), 'wx', 0o600);
  let bytes = 0; const hash = createHash('sha256');

  try {
    for await (const part of request) { const data = Buffer.from(part);

      bytes += data.length; hash.update(data); await file.writeFile(data); }

    await file.sync(); await file.close();
    await writeFile(join(root, 'requests', id + '.json'), JSON.stringify({ id, path: request.url, headers: request.rawHeaders, bytes, sha256: hash.digest('hex') }), { flag: 'wx', mode: 0o600 });
    response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  } catch (error) { await file.close().catch(() => {}); response.destroy(); console.error(String(error)); }
});

server.listen(0, '127.0.0.1', () => console.log(JSON.stringify({ endpoint: `http://127.0.0.1:${(server.address() as any).port}` })));
process.on('SIGTERM', () => { accepting = false; server.close(error => { if (error) { console.error(String(error)); process.exitCode = 1; } }); });
