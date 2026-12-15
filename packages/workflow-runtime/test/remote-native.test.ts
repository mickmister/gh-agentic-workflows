// Actual pinned Spec Kit + Pi, synthetic loopback inference, private bare Git.
// No paid inference, provider dispatch, or source publication.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, cp, symlink, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { decodeRecord, encodeRecord, type Versioned } from '../../workflow-tools/src/admission.ts';
import { remoteDigest, validateRemoteRecord, type RemoteVersioned } from '../../workflow-tools/src/remote-contract.ts';
import { claimRemoteRunner, type ReceivingFacts } from '../src/remote-receiver.ts';
import { runRemoteDevelopment } from '../src/remote-native.ts';
const sourceRoot = new URL('../../../', import.meta.url).pathname;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', '-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: '/tmp', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } }).trim();
test('remote claim -> separate runtime/deployment closure -> real native development -> independent evidence -> fenced retained completion', { timeout: 180000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-native-'));
  const runtime = join(root, 'runtime'), source = join(root, 'source'), remote = join(root, 'private.git'), home = join(root, 'invocation');
  await mkdir(runtime); await mkdir(source); await mkdir(remote);
  for (const path of ['agent-workflows/development', 'packages/workflow-runtime/src', 'packages/workflow-tools/src', 'packages/workflow-runtime/resources/spec-kit/agent-invocation']) {
    await mkdir(join(runtime, path, '..'), { recursive: true }); await cp(join(sourceRoot, path), join(runtime, path), { recursive: true });
  }
  await writeFile(join(runtime, 'package.json'), '{"type":"module"}');
  await symlink(join(sourceRoot, 'node_modules'), join(runtime, 'node_modules'));
  await mkdir(join(runtime, 'toolchains/spec-kit'), { recursive: true }); await symlink(join(sourceRoot, 'toolchains/spec-kit/.venv'), join(runtime, 'toolchains/spec-kit/.venv'));
  git(source, 'init', '-qb', 'main'); await writeFile(join(source, 'value.txt'), 'before\n');
  await writeFile(join(source, 'test.cjs'), "require('node:assert/strict').equal(require('node:fs').readFileSync('value.txt','utf8'),'after\\n');if(process.env.INFERENCE_API_KEY||process.env.REMOTE_APP_USER_TOKEN)throw Error('credential leak');\n");
  git(source, 'add', '.'); git(source, 'commit', '-qm', 'Controlled source'); const base = git(source, 'rev-parse', 'HEAD');
  git(remote, 'init', '--bare', '-q'); git(source, 'push', remote, 'HEAD:refs/heads/main');
  const runtimePin = { repository: 'fixture/runtime', commit: 'b'.repeat(40), path: 'package.json' };
  const definition = { repository: 'fixture/deployment', commit: 'a'.repeat(40), path: 'agent-workflows/development/workflow.yml' };
  const paths = ['agent-workflows/development/workflow.yml', 'agent-workflows/development/roles/implement.md', 'agent-workflows/development/roles/review.md', 'agent-workflows/development/schemas/review.json', 'agent-workflows/development/policies/implementer.json', 'agent-workflows/development/policies/reviewer.json'];
  const intent = { workspace: 'one', key: 'remote-native', workflow: 'development', input: { task: 'Change value to after', repos: ['app'] } };
  const specification = { version: 1 as const, intent, runtime: runtimePin, definition, resources: paths.map(path => ({ ...definition, path })),
    deployment: { repository: 'fixture/deployment', ref: 'refs/heads/accepted', commit: definition.commit, workflow: '.github/workflows/workflow-remote.yml' },
    execution: { model: 'fixture', timeoutSeconds: 150, sources: [{ member: 'app', repository: 'fixture/source', branch: 'main', check: [process.execPath, '--test', 'test.cjs'] }] },
    resolved: { intent, runtime: runtimePin, definition, sources: [{ repo: 'app', repository: 'fixture/source', commit: base, base }],
      policies: { standaloneResult: 'receipt' as const, onboardingStorage: 'configured-store' as const, workflowPublication: 'explicit' as const } } };
  const id = await remoteDigest(['remote-v1', 'one', 'github:123', intent.key]);
  let remoteRow: RemoteVersioned = { version: '1', value: await validateRemoteRecord({ version: 1, id, actor: 'github:123', installationId: 7, phase: 'attempted', specification,
    specDigest: await remoteDigest(specification), receipt: { id, workspace: 'one', state: 'dispatching', resolved: specification.resolved } }) };
  let sequence = 1;
  const records = { async read() { return structuredClone(remoteRow); }, async replace(_id: string, expected: string | null, value: RemoteVersioned['value']) {
    if (remoteRow.version !== expected) return null;
    remoteRow = { version: String(++sequence), value: await validateRemoteRecord(value) }; return structuredClone(remoteRow);
  }, async page() { return { rows: [structuredClone(remoteRow)] }; } };
  const facts: ReceivingFacts = { repository: 'fixture/deployment', ref: 'refs/heads/accepted', sha: definition.commit,
    workflow: `fixture/deployment/.github/workflows/workflow-remote.yml@refs/heads/accepted`, actor: 'fixture', actorId: '123', runId: '900', attempt: 1, event: 'workflow_dispatch' };
  const runner = await claimRemoteRunner(records, id, remoteRow.value.specDigest, facts, async () => {});
  const rows = new Map<string, Versioned>(); let revision = 0;
  const nativeRecords = { async read(key: string) { return structuredClone(rows.get(key) ?? null); }, async replace(key: string, expected: string | null, value: Versioned['value']) {
    await runner.active();
    if ((rows.get(key)?.version ?? null) !== expected) return null;
    const row = { version: String(++revision), value: decodeRecord(encodeRecord(value)) }; rows.set(key, row); return structuredClone(row);
  } };
  let reviews = 0, writes = 0;
  const model = createServer(async (req, res) => {
    let text = ''; for await (const part of req) text += part;
    const input = JSON.parse(text), lastUser = input.messages.findLastIndex((message: any) => message.role === 'user');
    const reviewing = JSON.stringify(input.messages.slice(0, lastUser + 1)).includes('Independently inspect');
    const toolDone = input.messages.slice(lastUser + 1).some((message: any) => message.role === 'tool');
    let delta: unknown, reason = 'stop';
    if (!reviewing && !toolDone) {
      writes++; delta = { role: 'assistant', content: '', tool_calls: [{ index: 0, id: `write-${writes}`, type: 'function', function: { name: 'workspace_operation', arguments: JSON.stringify({ area: 'source', operation: 'write', args: { path: 'value.txt', text: 'after\n' } }) } }] }; reason = 'tool_calls';
    } else if (reviewing) {
      reviews++; delta = { role: 'assistant', content: JSON.stringify({ candidate: git(source, 'rev-parse', 'HEAD'), verdict: 'approve', feedback: '' }) };
    } else delta = { role: 'assistant', content: 'Implemented.' };
    res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(`data: ${JSON.stringify({ id: 'synthetic', choices: [{ index: 0, delta, finish_reason: reason }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>(ok => model.listen(0, '127.0.0.1', ok));
  const previous = { ...process.env };
  for (const key of Object.keys(process.env)) if (/TOKEN|SECRET|ACCESS|INFERENCE|API_KEY/.test(key)) delete process.env[key];
  Object.assign(process.env, { INFERENCE_BASE_URL: `http://127.0.0.1:${(model.address() as { port: number }).port}/v1`, INFERENCE_API_KEY: 'loopback', WORKFLOW_MODEL_METADATA: '{"fixture":{"reasoning":false,"contextWindow":128000,"maxTokens":1000}}' });
  try {
    const result = await runner.start(() => runRemoteDevelopment({ record: runner.record, claim: runner.claim, records: nativeRecords,
      runtime, source, home, remote, signal: AbortSignal.timeout(150000), active: () => runner.active(),
      graph: readFileSyncGraph(),
      async resource(_parent, ref) {
        assert.ok(paths.includes(ref));
        return { pin: { ...definition, path: ref }, text: await readFile(join(runtime, ref), 'utf8') };
      } }));
    assert.equal(result.nativeCompletion, true); assert.ok(reviews > 0); assert.equal(writes, 1);
    const settled = await runner.retain('completed', result);
    assert.equal(settled.receipt.state, 'completed'); assert.equal(settled.receipt.provider?.repository, 'fixture/deployment');
    assert.equal((settled.receipt.result!.delivery as Record<string, unknown>).candidate, git(remote, 'rev-parse', 'refs/heads/main'));
    assert.notEqual(specification.runtime.repository, specification.definition.repository);
    assert.equal((result.native.independentSessions as string[]).length, 2);
    await assert.rejects(claimRemoteRunner(records, id, settled.specDigest, facts, async () => {}), /already claimed/);
  } finally {
    process.env = previous; model.closeAllConnections(); await new Promise<void>(ok => model.close(() => ok()));
    await rm(root, { recursive: true, force: true });
  }
  function readFileSyncGraph() { return execFileSync(process.execPath, ['-e', `process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(join(runtime, definition.path))},'utf8'))`], { encoding: 'utf8' }); }
});
