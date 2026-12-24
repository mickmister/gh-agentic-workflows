import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, cp, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { AdmissionAuthority, decodeRecord, encodeRecord, digest, type Versioned } from '../../workflow-tools/src/admission.ts';
import { RecoveryAuthority } from '../../workflow-tools/src/recovery.ts';
import { runDevelopment } from '../src/development-native.ts';
import { actionsService } from '../src/actions-service.ts';
import type { ActionsProfile } from '../src/actions-profile.ts';

const sourceRoot = new URL('../../../', import.meta.url).pathname;

function memory() {
  const rows = new Map<string, Versioned>(); let generation = 0;

  return { rows, records: { async read(id: string) { return structuredClone(rows.get(id) ?? null); }, async replace(id: string, expected: string | null, value: Versioned['value']) {
    if ((rows.get(id)?.version ?? null) !== expected) return null;

    const row = { version: String(++generation), value: decodeRecord(encodeRecord(value)) };

        rows.set(id, row);

        return structuredClone(row);
  } } };
}

function profile(commit: string): ActionsProfile {
  const runtime = { repository: 'owner/runtime', commit, path: '.github/workflows/workflow-dogfood.yml' };

  return { execution: { version: 2, workspace: 'test', runtime, definition: { ...runtime, path: 'agent-workflows/development/workflow.yml' },
    resources: ['agent-workflows/development/roles/implement.md', 'agent-workflows/development/roles/review.md', 'agent-workflows/development/schemas/review.json', 'agent-workflows/development/policies/implementer.json', 'agent-workflows/development/policies/reviewer.json'],
    github: { repository: 'owner/runtime', workflow: 'workflow-dogfood.yml', installationId: 1 },
    storage: { endpoint: `https://${'a'.repeat(32)}.r2.cloudflarestorage.com`, accountId: 'a'.repeat(32), bucket: 'existing-bucket',
      authorityPrefix: 'workflow/authority/', evidencePrefix: 'workflow/evidence/', accessKey: 'AUTH_ACCESS', secretKey: 'AUTH_SECRET', ttlSeconds: 600 }, timeoutSeconds: 300, retentionReserveSeconds: 30 },
    appId: 2, dispatchBranch: 'runtime', members: ['123'], origins: ['https://ui.example'], source: { member: 'source', repository: 'owner/source', branch: 'main', effects: ['read', 'edit', 'check', 'publish'],
      check: [process.execPath, '--test', 'test.cjs'] }, model: 'fixture', service: { host: '127.0.0.1', port: 8901 } };
}

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', '-C', cwd, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: '/tmp', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } }).trim();

for (const token of ['ghu_fixture', 'github_pat_fixture', 'ghp_fixture']) test(`${token.split('_')[0]}: authenticated production assembly denies foreign scope and retains same pins after dispatch ACK loss`, async () => {
  const p = profile('a'.repeat(40)), m = memory(), authority = new AdmissionAuthority(m.records); let dispatches = 0, resolutions = 0;

  const api = async (url: any, init: any) => {
    assert.equal(init.headers.authorization, `Bearer ${token}`); const route = String(url);

    if (!token.startsWith('ghu_')) assert(!route.includes('/installations'));

    if (route.endsWith('/user')) return Response.json({ id: 123, login: 'user' });

    if (/\/repos\/owner\/(runtime|source)$/.test(route)) return Response.json({ full_name: route.endsWith('/runtime') ? 'owner/runtime' : 'owner/source' });

    if (route.includes('/actions/workflows?')) return Response.json({ workflows: [] });

    if (route.includes('/user/installations?')) return Response.json({ installations: [{ id: 1, app_id: 2, permissions: { actions: 'write' } }] });

    if (route.includes('/repositories?')) return Response.json({ repositories: [{ full_name: 'owner/runtime' }, { full_name: 'owner/source' }] });

    if (route.endsWith('/permission')) return Response.json({ permission: 'write' });

    if (route.includes('/owner/runtime/git/ref/heads/runtime')) return Response.json({ object: { sha: p.execution.runtime.commit } });

    if (route.includes('/git/ref/heads/main')) { resolutions++;

      return Response.json({ object: { sha: (resolutions === 1 ? 'b' : 'c').repeat(40) } }); }

    if (route.endsWith('/dispatches')) { dispatches++;

      throw Error('lost dispatch ack'); }

    throw Error('Unexpected fixture route');
  };

  const handler = actionsService(p, authority, api as typeof fetch);
  const body = { tool: 'workflow_run', installationId: 1, workspace: 'test', input: { workspace: 'test', key: 'key', workflow: 'development', input: { task: 'change', repos: ['source'] } } };
  const request = (value: any, credential = token) => handler(new Request('https://service/v1/workflow', { method: 'POST', headers: { authorization: `Bearer ${credential}`, origin: 'https://ui.example' }, body: JSON.stringify(value) }));

  assert.equal((await request({ ...body, workspace: 'foreign' })).status, 403);
  assert.equal((await request({ ...body, input: { ...body.input, input: { ...body.input.input, branch: 'foreign' } } })).status, 403);
  assert.equal((await request(body, 'installation-token')).status, 403);
  assert.equal((await request(body)).status, 403);
  const retry = await request(body);

  assert.equal(retry.status, 200);
  const receipt = await retry.json() as any;

  assert.equal(receipt.resolved.sources[0].commit, 'b'.repeat(40));
  assert.equal(dispatches, 1); assert.equal(resolutions, 1);
  assert.equal([...m.rows.values()][0].value.launch?.kind, token.startsWith('ghu_') ? 'github-app-user' : 'github-pat-user');
});

for (const denial of ['revoked', 'nonmember', 'hidden-source', 'wrong-repository', 'read-role', 'actions-scope']) test(`PAT service refuses ${denial} before admission or dispatch`, async () => {
  const p = profile('a'.repeat(40)), m = memory();
  let dispatches = 0;

  const api: typeof fetch = async (url, init) => {
    const path = new URL(url instanceof Request ? url.url : url).pathname;

    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer github_pat_fixture');
    assert(!path.includes('/installations'));

    if (path === '/user') return denial === 'revoked' ? Response.json({}, { status: 401 }) : Response.json({ id: denial === 'nonmember' ? 999 : 123, login: 'user' });

    if (path === '/repos/owner/source' && denial === 'hidden-source') return Response.json({}, { status: 404 });

    if (/^\/repos\/owner\/(runtime|source)$/.test(path)) return Response.json({ full_name: denial === 'wrong-repository' ? 'foreign/source' : path.slice('/repos/'.length) });

    if (path.endsWith('/actions/workflows')) return Response.json({}, { status: denial === 'actions-scope' ? 403 : 200 });

    if (path.endsWith('/permission')) return Response.json({ permission: denial === 'read-role' ? 'read' : 'write' });

    if (path.endsWith('/dispatches')) dispatches++;

    throw Error(`Unexpected verification ${path}`);
  };

  const handler = actionsService(p, new AdmissionAuthority(m.records), api);
  const response = await handler(new Request('https://service/v1/workflow', { method: 'POST', headers: { authorization: 'Bearer github_pat_fixture' }, body: JSON.stringify({ tool: 'workflow_run', installationId: 1, workspace: 'test', input: { workspace: 'test', key: 'key', workflow: 'development', input: { task: 'change', repos: ['source'] } } }) }));

  assert.equal(response.status, 403); assert.equal(dispatches, 0); assert.equal(m.rows.size, 0);
  assert(!JSON.stringify(await response.json()).includes('github_pat_fixture'));
});

for (const mode of ['success', 'late-cancel', 'check-failure', 'setup-failure']) test(`real Spec Kit/Pi development observation: ${mode}`, { timeout: 180000 }, async () => {
  const lateCancel = mode === 'late-cancel';
  const root = await mkdtemp(join(process.env.WORKFLOW_SPINE_EVIDENCE ?? tmpdir(), 'development-spine-'));
  const checkout = join(root, 'runtime'), directory = join(root, 'source'), remote = join(root, 'remote.git'), home = join(root, 'execution');

  await mkdir(checkout); await mkdir(directory); await mkdir(remote); await mkdir(home);

  // Snapshot only executable closure; no real checkout/index changes or source commits.
  for (const path of ['agent-workflows/development', 'packages/workflow-runtime/src', 'packages/workflow-tools/src', 'packages/workflow-runtime/resources/spec-kit/agent-invocation']) {
    await mkdir(join(checkout, path, '..'), { recursive: true }); await cp(join(sourceRoot, path), join(checkout, path), { recursive: true });
  }

  await writeFile(join(checkout, 'package.json'), '{"type":"module"}');
  git(checkout, 'init', '-q'); git(checkout, 'add', '.'); git(checkout, 'commit', '-qm', 'Private executable fixture');
  const commit = git(checkout, 'rev-parse', 'HEAD');

  await symlink(join(sourceRoot, 'node_modules'), join(checkout, 'node_modules'));
  await mkdir(join(checkout, 'toolchains/spec-kit'), { recursive: true }); await symlink(join(sourceRoot, 'toolchains/spec-kit/.venv'), join(checkout, 'toolchains/spec-kit/.venv'));
  git(directory, 'init', '-qb', 'main'); await writeFile(join(directory, 'value.txt'), 'before\n');
  await writeFile(join(directory, 'test.cjs'), "const assert=require('node:assert/strict');assert.equal(require('node:fs').readFileSync('value.txt','utf8'),'after\\n');if(process.env.INFERENCE_API_KEY||process.env.WORKFLOW_SOURCE_TOKEN)throw Error('credential leak');\n");
  git(directory, 'add', '.'); git(directory, 'commit', '-qm', 'Initial'); const base = git(directory, 'rev-parse', 'HEAD');

  git(remote, 'init', '--bare', '-q'); git(directory, 'push', remote, 'HEAD:refs/heads/main');
  const p = profile(commit), m = memory(), authority = new AdmissionAuthority(m.records);

  if (mode === 'check-failure') { await writeFile(join(directory, 'test.cjs'), "throw Error('deterministic check rejection');\n"); }

  if (mode === 'setup-failure') { await (await import('node:fs/promises')).rm(home, { recursive: true }); await writeFile(home, 'not a directory'); }

  const admitted = await authority.admit('github:123', { id: 'unused', workspace: 'test', state: 'dispatching', resolved: {
    intent: { workspace: 'test', key: 'change', workflow: 'development', input: { task: 'Change value to after', repos: ['source'] } }, runtime: p.execution.runtime, definition: p.execution.definition,
    sources: [{ repo: 'source', repository: 'owner/source', commit: base, base }], policies: { standaloneResult: 'receipt', onboardingStorage: 'configured-store', workflowPublication: 'explicit' } } },
    { kind: 'github-app-user', userId: '123', installationId: 1, repository: 'owner/runtime', workspace: 'test', role: 'write', actions: 'write', policyDigest: digest(p), sourceEffects: ['source'] });

  await authority.update(admitted.current, { phase: 'attempted' });
  let reviews = 0, moved = false, pushes = 0; const requests: any[] = [];
  const model = createServer(async (req, res) => {
    let text = '';

    for await (const part of req) text += part;
    const input = JSON.parse(text);

    requests.push(input);
    const lastUser = input.messages.findLastIndex((v: any) => v.role === 'user');
    const prompt = JSON.stringify(input.messages.slice(0, lastUser + 1));
    const reviewing = prompt.includes('Independently inspect');
    const toolDone = input.messages.slice(lastUser + 1).some((v: any) => v.role === 'tool');
    let delta: any, reason = 'stop';
    const submitted = input.messages.slice(lastUser + 1).some((v: any) => v.role === 'tool' && v.tool_call_id === 'result-submit');

    if (submitted) delta = { role: 'assistant', content: 'Final commentary cannot override the receipt.' };
    else if (!reviewing && !toolDone) {
      delta = { role: 'assistant', content: '', tool_calls: [{ index: 0, id: `write-${requests.length}`, type: 'function', function: { name: 'workspace_operation', arguments: JSON.stringify({ area: 'source', operation: 'write', args: { path: 'value.txt', text: 'after\n' } }) } }] }; reason = 'tool_calls';
    } else if (reviewing) {
      reviews++;
      const candidate = git(directory, 'rev-parse', 'HEAD');

      if (reviews === 2 && !moved) {
        const advance = join(root, 'advance');

        git(root, 'clone', remote, advance); git(advance, 'checkout', '-B', 'main', base);
        await writeFile(join(advance, 'destination.txt'), 'advanced'); git(advance, 'add', '.'); git(advance, 'commit', '-qm', 'Destination advances'); git(advance, 'push', remote, 'HEAD:refs/heads/main'); moved = true;
      }

      delta = { role: 'assistant', tool_calls: [{ index: 0, id: 'result-submit', type: 'function', function: { name: 'agent_result_submit', arguments: JSON.stringify({ key: 'primary', payload: { candidate, verdict: reviews === 1 ? 'reject' : 'approve', feedback: reviews === 1 ? 'Please correct and explain' : '' } }) } }] }; reason = 'tool_calls';
    } else { delta = { role: 'assistant', tool_calls: [{ index: 0, id: 'result-submit', type: 'function', function: { name: 'agent_result_submit', arguments: JSON.stringify({ key: 'primary', payload: { summary: 'Implemented the change.' } }) } }] }; reason = 'tool_calls'; }

    res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(`data: ${JSON.stringify({ id: 'fixture', choices: [{ index: 0, delta, finish_reason: reason }] })}\n\ndata: [DONE]\n\n`);
  });

  await new Promise<void>(ok => model.listen(0, '127.0.0.1', ok));
  const previous = { ...process.env };

  // Tests normally run under env -i; explicitly remove all inherited inference/access material as defense in depth.
  for (const key of Object.keys(process.env)) if (/TOKEN|SECRET|ACCESS|INFERENCE|API_KEY/.test(key)) delete process.env[key];
  Object.assign(process.env, { INFERENCE_BASE_URL: `http://127.0.0.1:${(model.address() as any).port}/v1`, INFERENCE_API_KEY: 'loopback', WORKFLOW_MODEL_METADATA: '{"fixture":{"reasoning":false,"contextWindow":128000,"maxTokens":1000}}' });

  try {
    const binding = { actor: 'github:123', installationId: 1, workspace: 'test', execution: admitted.current.value.receipt.id, runtime: p.execution.runtime,
      provider: { repository: 'owner/runtime', runId: '1', attempt: 1, job: 'native' }, occurrence: 'development', contextDigest: digest(p), environmentDigest: digest('fixture'), deadline: Date.now() + 150000 };
    const abort = new AbortController();
    const running = runDevelopment({ profile: p, authority, recovery: new RecoveryAuthority(authority, { async readCheckpoint() { return null; }, async writeCheckpoint() {} }), binding,
      checkout, directory, home, remote, signal: abort.signal,
      async push(candidate) { pushes++; git(directory, 'push', remote, `${candidate}:refs/heads/main`);

        if (lateCancel) { abort.abort(Error('Canceled after remote accepted')); await writeFile(join(home, 'development-state.json'), ''); await (await import('node:fs/promises')).rm(join(home, 'development-state.json')); await mkdir(join(home, 'development-state.json')); }

        throw Error('push ACK lost'); } });

    if (mode === 'setup-failure' || mode === 'check-failure') {
      await assert.rejects(running);
      const retained = (await authority.records.read(binding.execution))!;

      assert.equal(retained.value.receipt.state, 'failed');
      assert.equal((retained.value.receipt.result!.stopped as any).nativeCompletion, false);
      assert.equal(retained.value.receipt.result!.delivery, undefined); assert.equal(pushes, 0);

      if (mode === 'setup-failure') assert.equal(git(remote, 'rev-parse', 'refs/heads/main'), base);
      else assert.notEqual(git(remote, 'rev-parse', 'refs/heads/main'), git(directory, 'rev-parse', 'HEAD'));

      const again = await runDevelopment({ profile: p, authority, recovery: new RecoveryAuthority(authority, { async readCheckpoint() { return null; }, async writeCheckpoint() {} }), binding, checkout, directory, home, remote, signal: new AbortController().signal });

      assert.equal(again.state, 'failed');

      return;
    }

    if (lateCancel) {
      await assert.rejects(running);
      const retained = (await authority.records.read(binding.execution))!;

      assert.equal(retained.value.receipt.state, 'canceled');
      const again = await runDevelopment({ profile: p, authority, recovery: new RecoveryAuthority(authority, { async readCheckpoint() { return null; }, async writeCheckpoint() {} }), binding, checkout, directory, home, remote, signal: new AbortController().signal });

      assert.equal(again.state, 'canceled');
      const delivery = retained.value.receipt.result!.delivery as any;

      assert.equal(delivery.state, 'delivered'); assert.equal(pushes, 1);
      await assert.rejects(authority.update(retained, { receipt: { ...retained.value.receipt, result: {} } }), /delivery fact/);
      assert.equal(git(remote, 'rev-parse', 'refs/heads/main'), delivery.candidate);

      return;
    }

    const result = await running;

    assert.equal(result.state, 'completed'); assert.equal(pushes, 1); assert(moved); assert(reviews >= 3);
    const delivery = result.result!.delivery as any;

    assert.equal(git(remote, 'rev-parse', 'refs/heads/main'), delivery.candidate);
    const state = JSON.parse(await readFile(join(home, 'development-state.json'), 'utf8'));

    assert.equal(state.cycle, 2); assert.equal(state.integration, 1); assert.notEqual(state.implementer, state.reviewer);
    const prefix = await readFile(join(home, 'native', state.reviewer.slice(8), 'session.jsonl'), 'utf8');

    assert(prefix.split('\n').filter(line => line && JSON.parse(line).type === 'message' && JSON.parse(line).message?.role === 'user').length >= 3);
    const rerun = await runDevelopment({ profile: p, authority, recovery: new RecoveryAuthority(authority, { async readCheckpoint() { return null; }, async writeCheckpoint() {} }), binding,
      checkout, directory, home, remote, signal: new AbortController().signal });

    assert.equal(rerun.state, 'completed'); assert.equal(pushes, 1);
  } finally {
    await writeFile(join(root, 'records.json'), JSON.stringify([...m.rows])); await writeFile(join(root, 'model-requests.json'), JSON.stringify(requests));
    process.env = previous; model.closeAllConnections(); await new Promise<void>(ok => model.close(() => ok()));
  }
});
