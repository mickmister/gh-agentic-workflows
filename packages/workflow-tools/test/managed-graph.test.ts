import './remote-authoring.test.ts';
import './remote-registration.test.ts';
import './remote-native-validation.test.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { githubRemoteHost } from '../src/remote-github.ts';
import type { Invocation } from '../src/definitions.ts';
const sha = 'a'.repeat(40);
const graph = `schema_version: '1.0'
workflow: {id: research, name: Research, version: 0.1.0}
inputs: {execution: {type: string}, model: {type: string}}
steps:
  - id: research
    type: workflow
    workflow: agent-invocation
    input:
      execution_ref: '{{ inputs.execution }}'
      invocation_key: research
      logical_generation: initial
      harness: pi
      model: '{{ inputs.model }}'
      prompt_ref: prompt.md
      tool_policy_ref: reader.json
`;
test('managed non-development native graph resolves and authorizes pinned interface/capability closure; shell/effect widening denied', async () => {
  let unsafe = false;
  const binding = { workspace: 'one', appId: 9, installationId: 7, members: ['1'], deployment: { repository: 'fixture/deploy', branch: 'main', workflow: '.github/workflows/remote.yml', catalog: 'catalog.json' },
    runtime: { repository: 'fixture/runtime', commit: sha, path: 'package.json' }, sources: [{ member: 'unused', repository: 'fixture/source', branch: 'main' }], workflows: ['research'], execution: { model: 'fixture', timeoutSeconds: 60, sources: [] } };
  const fetcher: typeof fetch = async input => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith('/user')) return Response.json({ id: 1, login: 'fixture' });
    if (url.includes('/user/installations?')) return Response.json({ installations: [{ id: 7, app_id: 9, permissions: { actions: 'write' } }] });
    if (url.includes('/repositories?')) return Response.json({ repositories: ['fixture/deploy', 'fixture/runtime', 'fixture/source'].map(full_name => ({ full_name })) });
    if (url.endsWith('/permission')) return Response.json({ permission: 'write' });
    if (url.includes('/git/ref/')) return Response.json({ object: { sha } });
    if (url.includes('/git/commits/')) return Response.json({ sha });
    const text = url.includes('catalog.json') ? JSON.stringify({ version: 1, workflows: [{ descriptor: { id: 'research', title: 'Research', interfaceEncoding: 'spec-kit-native', inputSchema: {}, outputSchema: {}, capabilities: [], effects: 'read', qualification: ['controlled native graph'] },
      execution: { adapter: 'native-read', capabilities: ['agent-invoke'] }, definition: 'graph.yml', resources: ['prompt.md', 'reader.json'] }] }) : url.includes('graph.yml') ? unsafe ? graph.replace('type: workflow', 'type: shell') : graph : '{}';
    return Response.json({ type: 'file', encoding: 'base64', size: Buffer.byteLength(text), content: Buffer.from(text).toString('base64') });
  };
  const context: Invocation = { actor: 'github:1', callId: 'fixture', signal: AbortSignal.timeout(10000), async authorize() {}, services: {} };
  const host = () => githubRemoteHost({ async binding() { return binding; }, async token() { return 'ghu_fixture'; }, async thread() { return undefined; } }, fetcher);
  const h = host(), p = await h.principal(context), spec = await h.resolve({ workspace: 'one', key: 'research', workflow: 'research', input: {} }, p);
  assert.equal(spec.execution?.adapter, 'native-read'); assert.deepEqual(spec.resolved.sources, []); await h.authorize(spec, p);
  unsafe = true; await assert.rejects(h.authorize(spec, p));
  const h2 = host(), p2 = await h2.principal(context); await assert.rejects(h2.resolve(spec.intent, p2));
});
