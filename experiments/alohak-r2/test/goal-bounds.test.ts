import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SingleGoal } from '../src/goal.js';
import { localS3 } from '../.build/fixture/transport.js';

test('coordination roundtrip does not impose previous experimental child, identifier, field or document caps', async () => {
  const s3 = await localS3();
  const goal = 'g'.repeat(81);
  const key = `offline/bounds/application-goals/${goal}.json`;
  const client = new SingleGoal(s3.endpoint, 'bucket', 'offline/bounds/', goal);
  const source = 's'.repeat(260_001);
  const children = Array.from({ length: 17 }, (_, i) => ({ id: `child-${i}`, scope: `scope-${i}` }));

  try {
    assert.equal((await client.create(source, 'scope', children)).kind, 'written');
    const pass = await client.read();

    assert.ok(pass);
    assert.equal(pass.state.source, source);
    assert.equal(pass.state.children.length, 17);
    assert.ok(Buffer.byteLength(s3.objects.get(key)!.body) > 256_000);
    assert.equal((await client.accept(pass)).kind, 'written');
    const stored = JSON.parse(s3.objects.get(key)!.body);

    assert.equal(stored.source, source);
    assert.deepEqual(stored.children.map((c: { id: string; scope: string }) => ({ id: c.id, scope: c.scope })), children);
    assert.equal(stored.accepted.version, pass.version);
    assert.equal(s3.attempts.filter(r => r.method === 'PUT').length, 2);
  } finally { client.close(); await s3.close(); }
});
