import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authorizeOperation } from '../authorize.ts';

test('repository-role authorization also requires exact trusted operation/source policy', async () => {
  let role = 'write', id = 123;

  const api: typeof fetch = async input => {
    const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input;

    return Response.json(url.endsWith('/permission') ? { permission: role } : { id });
  };

  const env = { GITHUB_TOKEN: 'fixture', GITHUB_REPOSITORY: 'owner/runtime', GITHUB_ACTOR: 'user', GITHUB_ACTOR_ID: '123', WORKFLOW_OPERATION: 'project-cache',
    PROJECT_CACHE_REQUEST: JSON.stringify({ sources: [{ repository: 'owner/source', branch: 'main' }] }),
    WORKFLOW_OPERATION_POLICY: JSON.stringify({ repository: 'owner/runtime', operations: ['project-cache'], sources: [{ repository: 'owner/source', branch: 'main', effects: ['project-cache'] }] }) };

  assert.equal((await authorizeOperation(env, api)).role, 'write');
  for (const patch of [{ WORKFLOW_OPERATION_POLICY: '' }, { WORKFLOW_OPERATION: 'cache-publish' }, { PROJECT_CACHE_REQUEST: JSON.stringify({ sources: [{ repository: 'owner/source', branch: 'foreign' }] }) }, { GITHUB_ACTOR_ID: '999' }]) await assert.rejects(authorizeOperation({ ...env, ...patch }, api));
  role = 'read'; await assert.rejects(authorizeOperation(env, api)); role = 'write'; id = 124; await assert.rejects(authorizeOperation(env, api));
});
