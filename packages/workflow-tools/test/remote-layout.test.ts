import { test } from 'node:test';
import assert from 'node:assert/strict';
import { remoteExecutionId, remoteRecordPrefix, remoteRecordKey, remoteDigest, sameRemoteScope } from '../src/remote-contract.ts';

test('portable canonical account identity separates stable attachments and preserves exact historical App paths', async () => {
  const app = { installationId: 7, workspace: 'one', actor: 'github:123' };
  const historical = `records/remote-v1/7/${await remoteDigest(['one', 'github:123'])}/records/`;

  assert.equal(await remoteRecordPrefix('records/', app), historical);
  assert.equal(await remoteExecutionId(app, 'key'), await remoteDigest(['remote-v1', 'one', 'github:123', 'key']));
  const account = { accountScope: 'shared', engagement: 'one', workspaceRef: 'ws-' + '1'.repeat(32), workspace: 'one', actor: 'github:123' };
  const id = await remoteExecutionId(account, 'key');

  assert.equal(remoteRecordKey(await remoteRecordPrefix('records/', account), id).endsWith(`/records/${id}.json`), true);

  for (const changed of [{ ...account, engagement: 'two' }, { ...account, workspaceRef: 'ws-' + '2'.repeat(32) }, { ...account, actor: 'github:456' }]) {
    assert.notEqual(await remoteExecutionId(changed, 'key'), id);
    assert.notEqual(await remoteRecordPrefix('records/', changed), await remoteRecordPrefix('records/', account));
  }

  assert.equal(sameRemoteScope(app, account), false);
  await assert.rejects(remoteExecutionId({ ...account, installationId: 7 }, 'key'));
});
