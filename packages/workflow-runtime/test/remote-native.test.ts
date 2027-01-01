// Actual pinned Spec Kit + Pi, synthetic loopback inference, private bare Git.
// No paid inference, provider dispatch, or source publication.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, cp, symlink, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { parse, stringify } from 'yaml';
import { decodeRecord, encodeRecord, type Versioned } from '../../workflow-tools/src/admission.ts';
import { submissionIdentity } from '../../workflow-tools/src/source-submission.ts';
import { remoteDigest, validateRemoteRecord, type RemoteVersioned } from '../../workflow-tools/src/remote-contract.ts';
import { claimRemoteRunner, type ReceivingFacts } from '../src/remote-receiver.ts';
import { runRemoteDevelopment } from '../src/remote-native.ts';

function largeGraph(text: string, count = 33, reused = false) {
  const graph = parse(text), step = graph.steps[0];

  graph.steps = Array.from({ length: count }, (_, i) => ({ ...step, id: `investigate-${i}`, input: { ...step.input, invocation_key: `research-${i}` } }));

  if (reused) graph.steps[1].input.session_ref = '{{ steps.investigate-0.output.session-ref }}';

  return stringify(graph);
}

const sourceRoot = new URL('../../../', import.meta.url).pathname;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', '-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: '/tmp', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } }).trim();

for (const mode of ['development', 'large-valid', 'reused-valid', 'reused-missing', 'missing', 'foreign', 'malformed']) test(`remote claim -> real pinned native ${mode}`, { timeout: 240000 }, async () => {
  const readOnly = mode !== 'development';
  let researchTurns = 0;
  const root = await mkdtemp(join(tmpdir(), 'remote-native-'));
  const runtime = join(root, 'runtime'), source = join(root, 'source'), remote = join(root, 'private.git'), home = join(root, 'invocation');

  await mkdir(runtime); await mkdir(source); await mkdir(remote);

  for (const path of ['agent-workflows/remote-development', 'agent-workflows/development', 'packages/workflow-runtime/src', 'packages/workflow-tools/src', 'packages/workflow-runtime/resources/spec-kit/agent-invocation']) {
    await mkdir(join(runtime, path, '..'), { recursive: true }); await cp(join(sourceRoot, path), join(runtime, path), { recursive: true });
  }

  await writeFile(join(runtime, 'package.json'), '{"type":"module"}');
  await symlink(join(sourceRoot, 'node_modules'), join(runtime, 'node_modules'));
  await mkdir(join(runtime, 'toolchains/spec-kit'), { recursive: true }); await symlink(join(sourceRoot, 'toolchains/spec-kit/.venv'), join(runtime, 'toolchains/spec-kit/.venv'));
  git(source, 'init', '-qb', 'main'); await writeFile(join(source, 'value.txt'), 'before\n');
  await writeFile(join(source, 'test.cjs'), "console.log('EXACT_RETAINED_CHECK_DETAIL'+'x'.repeat(6000));if(require('node:fs').readFileSync('value.txt','utf8')==='needs correction\\n')throw Error('Concrete source test failure: value requires correction');require('node:assert/strict').match(require('node:fs').readFileSync('value.txt','utf8'),/^after(?: and destination moved)?\\n$/);if(process.env.INFERENCE_API_KEY||process.env.REMOTE_APP_USER_TOKEN)throw Error('credential leak');\n");
  git(source, 'add', '.'); git(source, 'commit', '-qm', 'Controlled source'); const base = git(source, 'rev-parse', 'HEAD');

  git(remote, 'init', '--bare', '-q'); git(source, 'push', remote, 'HEAD:refs/heads/main');
  const lib = join(root, 'lib'), libRemote = join(root, 'lib.git');

  await mkdir(lib); await mkdir(libRemote);
  git(lib, 'init', '-qb', 'main'); await writeFile(join(lib, 'value.txt'), 'before\n'); git(lib, 'add', '.'); git(lib, 'commit', '-qm', 'library base');
  const libBase = git(lib, 'rev-parse', 'HEAD');

  git(libRemote, 'init', '--bare', '-q'); git(lib, 'push', libRemote, 'HEAD:refs/heads/main');

  // Admitted pre-existing human WIP range B -> WIP1 -> WIP2 (T).
  if (!readOnly) {
    await writeFile(join(source, 'value.txt'), 'human intermediate\n'); git(source, 'add', '.'); git(source, 'commit', '-qm', 'WIP first layer');
    await writeFile(join(source, 'human.txt'), 'second human layer\n'); git(source, 'add', '.'); git(source, 'commit', '-qm', 'WIP second layer');
  }

  const checkoutTip = git(source, 'rev-parse', 'HEAD');
  const members = [{ member: 'app', repository: 'fixture/source', branch: 'main', base, checkoutTip, directory: source, remote, check: [process.execPath, '--test', 'test.cjs'] },
    { member: 'lib', repository: 'fixture/lib', branch: 'main', base: libBase, checkoutTip: libBase, directory: lib, remote: libRemote, check: [process.execPath, '-e', "if(require('fs').readFileSync('value.txt','utf8')!=='after\\n')process.exit(1)"] }];
  const runtimePin = { repository: 'fixture/runtime', commit: 'b'.repeat(40), path: 'package.json' };
  const definition = { repository: 'fixture/deployment', commit: 'a'.repeat(40), path: 'agent-workflows/remote-development/workflow.yml' };
  const paths = ['agent-workflows/remote-development/workflow.yml', 'agent-workflows/remote-development/roles/implement.md', 'agent-workflows/remote-development/roles/review.md', 'agent-workflows/remote-development/schemas/review.json', 'agent-workflows/remote-development/policies/implementer.json', 'agent-workflows/remote-development/policies/reviewer.json'];
  const intent = { workspace: 'one', key: 'remote-native', workflow: readOnly ? 'research' : 'development', input: readOnly ? {} : { task: 'Change value to after', repos: ['app', 'lib'] } };
  const specification = { version: 1 as const, intent, runtime: runtimePin, definition, resources: paths.map(path => ({ ...definition, path })),
    deployment: { repository: 'fixture/deployment', ref: 'refs/heads/accepted', commit: definition.commit, workflow: '.github/workflows/workflow-remote.yml' },
    execution: { ...(readOnly ? { adapter: 'native-read' as const } : {}), model: 'fixture', timeoutSeconds: 230, sources: readOnly ? [] : members.map(({ member, repository, branch, check }) => ({ member, repository, branch, check })) },
    resolved: { intent, runtime: runtimePin, definition, sources: readOnly ? [] : members.map(({ member, repository, base, checkoutTip }) => ({ repo: member, repository, commit: checkoutTip, base })),
      policies: { standaloneResult: 'receipt' as const, onboardingStorage: 'configured-store' as const, workflowPublication: 'explicit' as const } } };
  const id = await remoteDigest(['remote-v1', 'one', 'github:123', intent.key]);
  let remoteRow: RemoteVersioned = { version: '1', value: await validateRemoteRecord({ version: 1, id, actor: 'github:123', installationId: 7, phase: 'attempted', specification,
    specDigest: await remoteDigest(specification), receipt: { id, workspace: 'one', state: 'dispatching', resolved: specification.resolved } }) };
  let sequence = 1;
  const records = { async read() { return structuredClone(remoteRow); }, async replace(_id: string, expected: string | null, value: RemoteVersioned['value']) {
    if (remoteRow.version !== expected) return null;

    remoteRow = { version: String(++sequence), value: await validateRemoteRecord(value) };

      return structuredClone(remoteRow);
  }, async page() { return { rows: [structuredClone(remoteRow)] }; } };
  const facts: ReceivingFacts = { repository: 'fixture/deployment', ref: 'refs/heads/accepted', sha: definition.commit,
    workflow: `fixture/deployment/.github/workflows/workflow-remote.yml@refs/heads/accepted`, actor: 'fixture', actorId: '123', runId: '900', attempt: 1, event: 'workflow_dispatch' };
  const runner = await claimRemoteRunner(records, id, remoteRow.value.specDigest, facts, async () => {});
  const rows = new Map<string, Versioned>(); let revision = 0;
  const nativeRecords = { async read(key: string) {
    const row = structuredClone(rows.get(key) ?? null);

    if (readOnly && row?.value.receipt.state === 'completed' && row.value.sealedResult) {
      if (mode === 'foreign') row.value.sealedResult.binding.contextDigest = 'f'.repeat(64);

      if (mode === 'malformed') row.value.receipt.result!.result_receipt = { malformed: true };
    }

    return row;
  }, async replace(key: string, expected: string | null, value: Versioned['value']) {
    await runner.active();

    if ((rows.get(key)?.version ?? null) !== expected) return null;

    const row = { version: String(++revision), value: decodeRecord(encodeRecord(value)) };

      rows.set(key, row);

      return structuredClone(row);
  } };
  let reviews = 0, writes = 0, inspections = 0, gitInspections = 0, reviewerDiagnostics = false, implementerDiagnostics = false;
  const diagnosticPayloads: unknown[] = [];
  const implementationCalls = [
    ['write', { member: 'app', path: 'value.txt', text: 'needs correction\n' }], ['git-commit', { member: 'app', message: 'Agent additional commit' }],
    ['write', { member: 'lib', path: 'value.txt', text: 'after\n' }], ['git-commit', { member: 'lib', message: 'library change' }],
  ];
  const bundle = () => ({ entries: members.map(member => ({ member: member.member, repository: member.repository, base: member.base, ...(git(member.remote, 'rev-parse', 'refs/heads/main') !== member.base ? { destinationBase: git(member.remote, 'rev-parse', 'refs/heads/main') } : {}), tip: git(member.directory, 'rev-parse', 'HEAD') })) });
  const model = createServer(async (req, res) => {
    let text = '';

    for await (const part of req) text += part;
    const input = JSON.parse(text), lastUser = input.messages.findLastIndex((message: any) => message.role === 'user');
    const reviewing = JSON.stringify(input.messages.slice(0, lastUser + 1)).includes('Independently assess');
    const count = input.messages.slice(lastUser + 1).filter((message: any) => message.role === 'tool').length;
    // Reviewer chooses source reads and retained checks, not a host-prescribed
    // Git checklist. Later turns reuse human WIP context from the same session.
    const reviewerCalls = [['read', { member: 'app', path: 'value.txt' }],
      ...(reviews === 0 ? [['read', { member: 'app', path: 'human.txt' }]] : []),
      ['read', { member: 'lib', path: 'value.txt' }],
      ...await Promise.all(members.map(async member => ['check-read', { member: member.member, repository: member.repository, candidate: git(member.directory, 'rev-parse', 'HEAD'), bundle: await submissionIdentity(bundle()) }]))];
    const integration = !reviewing && JSON.stringify(input.messages.slice(0, lastUser + 1)).includes('resolveRequired');
    const correction = integration && reviews >= 3;

    if (!readOnly && count === 0 && reviews <= 1 && JSON.stringify(input.messages[lastUser]).includes('Concrete source test failure: value requires correction')) {
      diagnosticPayloads.push(input.messages[lastUser]);

      if (reviewing) reviewerDiagnostics = true; else implementerDiagnostics = true;
    }

    const calls = reviewing ? reviewerCalls : !integration && reviews === 1 ? [
      ['write', { member: 'app', path: 'value.txt', text: 'after\n' }],
      ['git-commit', { member: 'app', message: 'Agent corrects concrete source test failure' }], ['git-submit', bundle()],
    ] : correction ? [
      ['write', { member: 'lib', path: 'review-correction.txt', text: 'Independent integrated review correction\n' }],
      ['git-commit', { member: 'lib', message: 'Agent addresses independent integrated review feedback' }], ['git-submit', bundle()],
    ] : integration ? [
      ['read', { member: 'app', path: 'value.txt' }], ['git-history', { member: 'app' }],
      ['write', { member: 'app', path: 'value.txt', text: 'after and destination moved\n' }], ['git-commit', { member: 'app', message: 'Agent resolves textual destination conflict' }],
      ['git-submit', bundle()],
    ] : [...implementationCalls, ['git-submit', bundle()]];
    let delta: unknown, reason = 'stop';
    const submitted = input.messages.slice(lastUser + 1).some((message: any) => message.role === 'tool' && message.tool_call_id === 'result-submit');

    if (submitted) delta = { role: 'assistant', content: 'Commentary only; sealed result remains authoritative.' };
    else if (mode === 'missing' || mode === 'reused-missing' && researchTurns++ > 0) delta = { role: 'assistant', content: '{"summary":"valid-looking JSON is not submission"}' };
    else if (readOnly) { delta = { role: 'assistant', tool_calls: [{ index: 0, id: 'result-submit', type: 'function', function: { name: 'agent_result_submit', arguments: JSON.stringify({ key: 'primary', payload: { summary: 'Controlled native research result.' } }) } }] }; reason = 'tool_calls'; }
    else if (count < calls.length) {
      const [operation, args] = calls[count];

      if (reviewing) { inspections++;

        if (typeof operation === 'string' && operation.startsWith('git-')) gitInspections++; }
      else if (operation === 'write') writes++;

      delta = { role: 'assistant', content: '', tool_calls: [{ index: 0, id: `git-${count}`, type: 'function', function: { name: 'workspace_operation', arguments: JSON.stringify({ area: 'source', operation, args }) } }] }; reason = 'tool_calls';
    } else if (reviewing) {
      const inspectedBytes = JSON.stringify(input.messages.slice(lastUser + 1));

      assert.ok(inspectedBytes.includes('after') || inspectedBytes.includes('needs correction'));
      assert.ok(JSON.stringify(input.messages).includes('second human layer'), 'Same reviewer context retains earlier source evidence');
      assert.ok(inspectedBytes.includes('EXACT_RETAINED_CHECK_DETAIL'), 'Detailed retained check output beyond payload tails must be read');

      for (const member of members) {
        const evidence = input.messages.slice(lastUser + 1).filter((message: any) => message.role === 'tool').map((message: any) => JSON.stringify(message)).find((message: string) => message.includes('retention') && message.includes(member.repository));

        assert.ok(evidence?.includes(git(member.directory, 'rev-parse', 'HEAD')), 'Check evidence must bind exact current candidate');
        assert.ok(evidence?.includes(await submissionIdentity(bundle())), 'Check evidence must bind complete vector');
      }

      const identity = await submissionIdentity(bundle());

      reviews++;

      if (reviews === 2) { // Actual destination movement AFTER original candidate inspection.
        const advance = join(root, 'advance');

        git(root, 'clone', remote, advance); git(advance, 'checkout', 'main');
        await writeFile(join(advance, 'value.txt'), 'destination moved\n'); git(advance, 'add', '.'); git(advance, 'commit', '-qm', 'Independent destination change'); git(advance, 'push', 'origin', 'HEAD:main');
      }

      delta = { role: 'assistant', tool_calls: [{ index: 0, id: 'result-submit', type: 'function', function: { name: 'agent_result_submit', arguments: JSON.stringify({ key: 'primary', payload: { bundle: identity, verdict: reviews === 3 ? 'reject' : 'approve', feedback: reviews === 3 ? 'Add review-correction.txt explaining the integrated result in lib; preserve all original and destination commits.' : '' } }) } }] }; reason = 'tool_calls';
    }
    else { delta = { role: 'assistant', tool_calls: [{ index: 0, id: 'result-submit', type: 'function', function: { name: 'agent_result_submit', arguments: JSON.stringify({ key: 'primary', payload: { summary: 'Submitted Git refs.' } }) } }] }; reason = 'tool_calls'; }

    res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(`data: ${JSON.stringify({ id: 'synthetic', choices: [{ index: 0, delta, finish_reason: reason }] })}\n\ndata: [DONE]\n\n`);
  });

  await new Promise<void>(ok => model.listen(0, '127.0.0.1', ok));
  const previous = { ...process.env };

  for (const key of Object.keys(process.env)) if (/TOKEN|SECRET|ACCESS|INFERENCE|API_KEY/.test(key)) delete process.env[key];
  Object.assign(process.env, { INFERENCE_BASE_URL: `http://127.0.0.1:${(model.address() as { port: number }).port}/v1`, INFERENCE_API_KEY: 'loopback', WORKFLOW_MODEL_METADATA: '{"fixture":{"reasoning":false,"contextWindow":128000,"maxTokens":1000}}' });

  try {
    const executionWork = runner.start(() => runRemoteDevelopment({ record: runner.record, claim: runner.claim, records: nativeRecords,
      runtime, source, home, remote, members, networkEnv: { GIT_ALLOW_PROTOCOL: 'file' }, signal: AbortSignal.timeout(230000), active: () => runner.active(),
      graph: readOnly ? largeGraph(`schema_version: '1.0'\nworkflow: {id: research, name: Managed research, version: 0.1.0}\ninputs:\n  execution: {type: string, required: true}\n  model: {type: string, required: true}\nsteps:\n  - id: investigate\n    type: workflow\n    workflow: agent-invocation\n    input:\n      execution_ref: '{{ inputs.execution }}'\n      invocation_key: research\n      logical_generation: initial\n      harness: pi\n      model: '{{ inputs.model }}'\n      prompt_ref: agent-workflows/remote-development/roles/implement.md\n      tool_policy_ref: agent-workflows/remote-development/policies/implementer.json\n      payload: controlled-research\n`, mode === 'large-valid' ? 33 : mode.startsWith('reused') ? 2 : 1, mode.startsWith('reused')) : readFileSyncGraph(),
      async resource(_parent, ref) {
        assert.ok(paths.includes(ref));

        return { pin: { ...definition, path: ref }, text: readOnly && ref.endsWith('implementer.json') ? '{"role":"reader","allowed":[]}' : await readFile(join(runtime, ref), 'utf8') };
      } }));

    if (['missing', 'foreign', 'malformed', 'reused-missing'].includes(mode)) {
      await assert.rejects(executionWork);
      assert([...rows.values()].some(row => row.value.completion), 'Native completion alone is not result success');

      return;
    }

    const result = await executionWork;

    assert.equal(result.nativeCompletion, true);

    if (readOnly) {
      assert.equal('sourceEffects' in result && result.sourceEffects, 'none'); assert.equal(result.native.independentSessions.length, mode === 'large-valid' ? 33 : 1);
      const settled = await runner.retain('completed', result);

      assert.equal(settled.receipt.state, 'completed');
      assert.equal(git(source, 'rev-parse', 'HEAD'), base);

      return;
    }

    assert.ok(reviewerDiagnostics); assert.ok(implementerDiagnostics);
    await writeFile(join(root, 'check-diagnostic-payloads.json'), JSON.stringify(diagnosticPayloads, null, 2));
    assert.ok(reviews > 0); assert.equal(writes, 5); assert.ok(inspections >= 6);
    assert.equal(gitInspections, 0, 'Current approvals settle without prescribed Git calls');
    const settled = await runner.retain('completed', result);

    assert.equal(settled.receipt.state, 'completed'); assert.equal(settled.receipt.provider?.repository, 'fixture/deployment');
    assert.equal((settled.receipt.result!.delivery as any).entries[0].integrated, git(remote, 'rev-parse', 'refs/heads/main'));
    assert.equal((settled.receipt.result!.delivery as any).entries[1].integrated, git(libRemote, 'rev-parse', 'refs/heads/main'));
    assert.equal(git(source, 'log', '--format=%s', `${base}..HEAD`).split('\n').filter(line => line.startsWith('WIP')).length, 2);
    const delivery = (settled.receipt.result!.delivery as any).entries[0];

    assert.equal(delivery.base, base); assert.equal(delivery.checkoutTip, checkoutTip);
    assert.notEqual(delivery.destinationBase, base);
    assert.equal(git(source, 'merge-base', '--is-ancestor', checkoutTip, delivery.candidate), '');
    assert.ok(git(source, 'diff', base, delivery.candidate).includes('+second human layer'));
    assert.ok(git(source, 'diff', base, delivery.integrated).includes('+after and destination moved'));
    const submitted = (settled.receipt.result!.submission as any).submitted.entries[0];

    assert.deepEqual(submitted, { member: 'app', repository: 'fixture/source', base, tip: delivery.candidate });
    assert.ok(git(source, 'log', '--format=%s', `${base}..HEAD`).includes('Agent resolves textual destination conflict'));
    assert.ok(git(lib, 'log', '--format=%s', `${libBase}..HEAD`).includes('Agent addresses independent integrated review feedback'));
    const reviewTurns = [...rows.values()].filter(row => row.value.receipt.resolved.intent.input.invocation_key === 'review');

    assert.equal(reviewTurns.length, reviews);
    assert.equal(new Set(reviewTurns.map(row => row.value.receipt.resolved.intent.input.logical_generation)).size, reviews);
    const origin = reviewTurns[0].value.receipt.id;

    for (const [index, row] of reviewTurns.entries()) {
      assert.equal(row.value.receipt.resolved.intent.input.session_ref, index ? `session:${origin}` : '');
      assert.equal(row.value.completion?.origin, origin);
    }

    const prefix = await readFile(join(home, 'native', origin, 'session.jsonl'), 'utf8');

    assert.equal(prefix.split('\n').filter(line => line && JSON.parse(line).type === 'message' && JSON.parse(line).message?.role === 'user').length, reviews);
    assert.equal(new Set(reviewTurns.map(row => row.value.completion?.origin)).size, 1);
    const reviewerHead = rows.get(origin)!.value.session!;
    const implementerOrigin = (result.native.independentSessions as string[]).find(value => value !== origin)!;

    assert.notEqual(reviewerHead.nativeId, rows.get(implementerOrigin)!.value.session!.nativeId);
    const reviewHistory = (rows.get(result.native.execution as string)!.value.receipt.result as any).reviews;

    assert.ok(reviewHistory.some((review: any) => !review.approved && review.feedback.includes('Add review-correction.txt')));
    assert.ok(reviews >= 4); assert.notEqual((settled.receipt.result!.delivery as any).entries[0].candidate, (settled.receipt.result!.delivery as any).entries[0].integrated);
    assert.notEqual(specification.runtime.repository, specification.definition.repository);
    assert.equal((result.native.independentSessions as string[]).length, 2);
    await assert.rejects(claimRemoteRunner(records, id, settled.specDigest, facts, async () => {}), /already claimed/);
  } finally {
    process.env = previous; model.closeAllConnections(); await new Promise<void>(ok => model.close(() => ok()));

    if (process.env.REMOTE_TEST_KEEP) console.error('Fixture retained:', root); else await rm(root, { recursive: true, force: true });
  }

  function readFileSyncGraph() { return execFileSync(process.execPath, ['-e', `process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(join(runtime, definition.path))},'utf8'))`], { encoding: 'utf8' }); }
});
