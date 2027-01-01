import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { checkPreviewRestart } from './preview-canary.js';
import { runPreviewCanary } from './preview-canary-parent.js';

test('restart protocol uses installed SDK, separate IDs, exact directory and unchanged empty histories', async () => {
  for (const fault of ['none', 'missing', 'changed', 'history', 'cleanup', 'allocation', 'directory', 'duplicate', 'redirect', 'cancel', 'numeric', 'blank', 'final-cancel'] as const) {
    const events: string[] = [];
    const controller = new AbortController();
    let posts = 0;
    let gets = 0;
    const operation = checkPreviewRestart('/trusted/workspace', {
      async start(role, generation) {
        events.push(`start:${role}:${generation}`);
        const server = createServer(async (request, response) => {
          const url = new URL(request.url!, 'http://localhost');

          if (request.method === 'GET') gets++;

          assert.equal(url.searchParams.get('directory'), '/trusted/workspace');
          assert.equal(request.headers.authorization, undefined);
          assert.ok(request.method === 'POST' ? url.pathname === '/session' : /^\/session\/[^/]+(?:\/message)?$/.test(url.pathname));

          if (request.method === 'POST') {
            posts++;
            let body = '';

            for await (const chunk of request) body += chunk;
            assert.deepEqual(JSON.parse(body), { title: `preview restart ${role}` });
          }

          if ((fault === 'missing' && generation === 1) || (fault === 'allocation' && request.method === 'POST')) {
            response.writeHead(500).end('{}');

 return;
          }

          if (fault === 'redirect' && request.method === 'POST') { response.writeHead(302, { location: '/session' }).end();

 return; }

          if (fault === 'cancel' && request.method === 'POST') controller.abort();

          response.setHeader('content-type', 'application/json');
          response.end(JSON.stringify(url.pathname.endsWith('/message') ? (fault === 'history' && generation === 1 ? [{}] : [])
            : { id: fault === 'changed' && generation === 1 ? 'replacement' : (fault === 'numeric' ? (role === 'reviewer' ? 1 : 2) : fault === 'blank' ? '   ' : fault === 'duplicate' ? 'shared-id' : `server-${role}`), directory: fault === 'directory' ? '/wrong' : '/trusted/workspace' }));
        });

        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();

        assert.ok(address && typeof address !== 'string');

        return { baseUrl: `http://127.0.0.1:${address.port}`, async stop() {
          events.push(`stop:${role}:${generation}`);
          await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));

          if (fault === 'final-cancel' && role === 'interview' && generation === 1) controller.abort();

          if (fault === 'cleanup') throw Error('Uncertain cleanup');
        } };
      },
    }, controller.signal);

    if (fault === 'none') {
      assert.deepEqual(await operation, [
        { role: 'reviewer', sessionId: 'server-reviewer', directory: '/trusted/workspace', historyCount: 0 },
        { role: 'interview', sessionId: 'server-interview', directory: '/trusted/workspace', historyCount: 0 },
      ]);
      assert.equal(posts, 2);
      assert.deepEqual(events, ['start:reviewer:0', 'stop:reviewer:0', 'start:reviewer:1', 'stop:reviewer:1',
        'start:interview:0', 'stop:interview:0', 'start:interview:1', 'stop:interview:1']);
    } else {
      await assert.rejects(operation);
      assert.equal(posts, fault === 'duplicate' || fault === 'final-cancel' ? 2 : 1, 'uncertain allocation or verification never creates replacement');

      if (fault === 'numeric' || fault === 'blank') assert.equal(gets, 0, 'malformed identity rejected BEFORE SDK path use');

      if (fault === 'final-cancel') {
        assert.equal(controller.signal.aborted, true);
        assert.equal(events.at(-1), 'stop:interview:1');
      }

      if (fault !== 'duplicate' && fault !== 'final-cancel') assert.ok(!events.some(event => event.includes('interview')));

      assert.ok(events.at(-1)?.startsWith('stop:'));
    }
  }
});

test('parent entry refuses missing admission before any native operation', async () => {
  const evidence: string[] = [];

  const record = (stage: string, status: string) => { evidence.push(`${stage}:${status}`); };

  await assert.rejects(runPreviewCanary([], record), /^Error: Canary failed; no qualification$/);
  await assert.rejects(runPreviewCanary(['--parent-network-none-disposable', '/unused', '0'], record), /^Error: Canary failed; no qualification$/);
  assert.deepEqual(evidence, ['admission:begin', 'admission:failed', 'admission:begin', 'admission:failed']);
});
