import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { FactorySubject } from '../../src/factory/subject.js';
import { defaultScenario, scenarioSchema, phaseOutput, toolArgs, bindTools, agentPhase, type AgentAdapter, type AgentInit, type AgentHost, type Durable, type Scenario } from '../../src/factory/api.js';

const evidence = resolve(process.env.FACTORY_EVIDENCE ?? '.factory-evidence');

await mkdir(evidence, { recursive: true });
const subject = new FactorySubject(evidence);
const checks: string[] = [];

function check(name: string, fn: () => void) { fn(); checks.push(name); }

async function setup(scenario: Scenario = defaultScenario()) { await subject.reset(scenario);

  return subject.perform('startParent'); }

async function finish() { await subject.perform('deliverReturns');

  return subject.perform('retryNotification'); }

const storedEvent = z.object({ event: z.object({ type: z.string(), stepId: z.string().optional(), attempts: z.array(z.unknown()).optional(), result: z.unknown().optional() }).passthrough() });
const events = (histories: Record<string, unknown>, id: string) => z.array(storedEvent).parse(histories[id]).map(row => row.event);

try {
  // A non-scripted adapter is injected directly; output validation belongs to the phase.
  const directCtx: Durable = {
    step: async (id, fn) => fn({ id, attempt: 1, runtime: { timeRemaining: () => Infinity, shouldYield: () => false }, signal: new AbortController().signal }),
    waitForEvent: async () => { throw Error('unexpected wait'); },
  };
  let alternateCalls = 0;
  const alternate: AgentAdapter = { async run<O, I>(init: AgentInit<O, I>): Promise<O> {
    alternateCalls++;
    assert.deepEqual(init.input, { task: 'alternate adapter task' });
    assert.equal((await init.tools.evidence_read({ resource: 'alternate' })).text, 'fixture evidence: alternate');

    return init.output.parse({ qualified: true, note: 'alternate adapter result' });
  } };
  const host: AgentHost = { adapter: alternate, audit: async () => {}, capabilities: ['evidence_read'], allowed: ['evidence_read'] };
  const directPhase = agentPhase({ key: 'alternate', prompt: { path: 'owned', text: 'workflow-owned prompt' }, skills: [], input: z.strictObject({ task: z.string() }), output: phaseOutput, maxAttempts: 1 });
  const alternateResult = await directPhase(directCtx, 'alternate-occurrence', { task: 'alternate adapter task' }, host);

  check('different injected adapter receives typed context and callable tools', () => { assert.equal(alternateCalls, 1); assert.deepEqual(alternateResult, { qualified: true, note: 'alternate adapter result' }); });
  const invalid: AgentAdapter = { async run<O>(): Promise<O> { return JSON.parse('{"qualified":"not boolean","note":"unchecked"}') as O; } };

  await assert.rejects(directPhase(directCtx, 'invalid-occurrence', { task: 'invalid output' }, { ...host, adapter: invalid }), /boolean/);
  checks.push('factory rejects unchecked invalid output from alternate adapter');
  const admitted = await setup();

  check('fanout admits both children before first join', () => assert.deepEqual(admitted.admittedChildIds, ['A', 'B']));
  await subject.perform('runChildB');
  const early = await subject.snapshot();

  check('early return observed in real store', () => { assert.deepEqual(early.retainedResultIds, ['B']); assert.deepEqual(early.consumedResultIds, []); });
  const beforeDuplicate = await subject.facts();

  await subject.perform('runChildB');
  const afterDuplicate = await subject.facts();

  check('duplicate terminal dispatch neither re-runs agent nor changes terminal history', () => {
    assert.deepEqual(afterDuplicate.histories['["parent","B"]'], beforeDuplicate.histories['["parent","B"]']);
    assert.equal(afterDuplicate.audit.length, beforeDuplicate.audit.length);
  });
  await subject.perform('runChildA');
  const joined = await subject.perform('deliverReturns');

  check('retained early result consumed only after actual matching waits', () => { assert.deepEqual(joined.consumedResultIds, ['A', 'B']); assert.equal(joined.parentFinished, false); });
  const done = await subject.perform('retryNotification');

  check('lost HTTP acknowledgement reconciles one effect with two attempts', () => { assert.equal(done.parentFinished, true); assert.equal(done.notificationEffectCount, 1); assert.equal(done.notificationAttempts, 2); });
  const duplicateNotify = await subject.perform('retryNotification');

  check('duplicate notification driver does not repeat finished effect', () => assert.equal(duplicateNotify.notificationAttempts, 2));
  const facts = await subject.facts();
  const inits = facts.audit.filter(row => row.kind === 'agent-init');

  check('workflow-owned prompt/skill bytes reach both phases of both agents', () => {
    assert.equal(inits.length, 4);
    assert.deepEqual(new Set(inits.map(row => z.object({ path: z.string() }).parse(row.prompt).path)), new Set(['tests/factory/resources/implement.md','tests/factory/resources/review.md']));

    for (const row of inits) { assert.ok(z.object({ text: z.string().min(20) }).parse(row.prompt)); assert.equal(z.array(z.object({ path: z.literal('tests/factory/resources/check.md'), text: z.string().min(20) })).parse(row.skills).length, 1); assert.ok(row.outputSchema); }
  });
  check('actual Devframe handlers called from injected init tools', () => assert.equal(facts.audit.filter(row => row.kind === 'tool').length, 4));
  check('fresh process HOME/cwd and environment allowlist for each job', () => {
    const logs = z.array(z.object({ cwd: z.string(), home: z.string(), envKeys: z.array(z.string()), pid: z.number() }).passthrough()).parse(facts.logs);

    assert.equal(new Set(logs.map(row => row.cwd)).size, logs.length); assert.equal(new Set(logs.map(row => row.home)).size, logs.length);
    for (const row of logs) for (const key of row.envKeys) assert.ok(['PATH','LANG','TZ','HOME','TMPDIR','MODEL_URL','FACTORY_SINK','FACTORY_MUTATION'].includes(key));
    assert.ok(new Set(logs.map(row => row.pid)).size >= 6);
  });
  await writeFile(resolve(evidence, 'positive-facts.json'), JSON.stringify(facts, null, 2));
  // Same task identities; ONLY serialized behavior changes.
  const human = defaultScenario();

  human.A.human = true; human.A.answer = 'Please implement only the reviewed scope, answer 73';
  human.A.implement.output = { qualified: true, note: 'exact implementation artifact 29' };
  await setup(human); await subject.perform('runChildA'); await subject.perform('runChildB');
  const paused = await subject.snapshot();

  check('one branch human-paused while sibling fully qualifies', () => { assert.deepEqual(paused.terminalChildIds, ['B']); assert.equal(paused.parentPaused, true); });
  const stillPaused = await subject.perform('deliverReturns');

  check('no premature join during human pause', () => { assert.equal(stillPaused.parentFinished, false); assert.deepEqual(stillPaused.consumedResultIds, []); });
  await subject.perform('runChildA');
  const resumed = await finish();

  check('serialized human answer resumes same branch and finishes parent', () => assert.equal(resumed.parentFinished, true));
  const humanFacts = await subject.facts();

  check('exact human wait answer and implementation result reach adapter boundary', () => {
    const inputs = humanFacts.audit.filter(row => row.kind === 'agent-init' && String(row.occurrence).startsWith('["parent","A"]'));

    assert.equal(inputs.length, 2);
    assert.deepEqual(inputs[0].input, { humanAnswer: human.A.answer });
    assert.deepEqual(inputs[1].input, { humanAnswer: human.A.answer, implementation: human.A.implement.output });
  });
  // Move the human script to B with no workflow source change.
  const moved = defaultScenario();

  moved.B.human = true;
  await setup(moved); await subject.perform('runChildA'); await subject.perform('runChildB');
  const movedState = await subject.snapshot();

  check('human behavior moves to other child by testcase data alone', () => assert.deepEqual(movedState.terminalChildIds, ['A']));
  await subject.perform('runChildB'); assert.equal((await finish()).parentFinished, true);
  const transient = defaultScenario();

  transient.A.implement.transientFailures = 1;
  await setup(transient); await subject.perform('runChildA');
  const retryFacts = await subject.facts();
  const attempts = retryFacts.audit.filter(row => row.kind === 'attempt' && String(row.operationKey).includes('implement'));

  check('known transient retry bounded and operation key stable', () => { assert.equal(attempts.length, 2); assert.deepEqual(attempts.map(row => row.attempt), [1,2]); assert.equal(attempts[0].operationKey, attempts[1].operationKey); });
  check('runtime stores actual successful retry attempt history', () => assert.equal(events(retryFacts.histories, '["parent","A"]').find(event => event.stepId === 'implement')?.attempts?.length, 2));
  const terminal = defaultScenario();

  terminal.A.implement.transientFailures = 3;
  await setup(terminal); await subject.perform('runChildA');
  const failedBefore = await subject.facts();

  await subject.perform('runChildA'); const failedAfter = await subject.facts();

  check('terminal STEP_FAILED replay does not reset retry budget', () => {
    assert.ok(events(failedBefore.histories, '["parent","A"]').some(event => event.type === 'STEP_FAILED'));
    assert.equal(failedBefore.audit.filter(row => row.kind === 'attempt').length, 2);
    assert.deepEqual(failedBefore.histories['["parent","A"]'], failedAfter.histories['["parent","A"]']);
    assert.deepEqual(failedBefore.audit, failedAfter.audit);
  });

  for (const mode of ['wrong-output','wrong-tool-args','missing-tool','forbidden-tool','unknown-tool','unqualified-review'] as const) {
    const scenario = defaultScenario(); const script = scenario.A.implement;

    if (mode === 'wrong-output') script.output = { qualified: 'yes', note: 'bad' };

    if (mode === 'wrong-tool-args') script.calls[0].args = { resource: 7 };

    if (mode === 'missing-tool') script.omitTools = true;

    if (mode === 'forbidden-tool') script.forbidTools = true;

    if (mode === 'unknown-tool') script.calls[0].name = 'workflow_publish';

    if (mode === 'unqualified-review') scenario.A.review.output = { qualified: false, note: 'review rejected' };

    await setup(scenario); const failed = await subject.perform('runChildA');

    check(`runtime negative control: ${mode}`, () => { assert.deepEqual(failed.terminalChildren, [{ id: 'A', status: 'failed' }]); assert.equal(failed.parentFinished, false); });
  }

  const unretained = defaultScenario();

  unretained.mutation = 'omit-result-retention';
  await setup(unretained); const nativeOnly = await subject.perform('runChildA');

  check('native terminal execution remains observable without retained application result', () => {
    assert.deepEqual(nativeOnly.terminalChildren, [{ id: 'A', status: 'ok' }]);
    assert.deepEqual(nativeOnly.terminalChildIds, ['A']);
    assert.deepEqual(nativeOnly.retainedResultIds, []);
    assert.deepEqual(nativeOnly.consumedResultIds, []);
    assert.equal(nativeOnly.parentFinished, false);
  });
  check('strict runtime output rejects unknown fields', () => assert.throws(() => phaseOutput.parse({ qualified: true, note: 'ok', admin: true })));
  check('strict runtime public scenario rejects unknown fields', () => assert.throws(() => scenarioSchema.parse({ ...defaultScenario(), admin: true })));
  check('strict runtime tool input rejects excess fields', () => assert.throws(() => toolArgs.parse({ resource: 'source', admin: true })));
  const tools = await bindTools({ occurrence: 'negative-direct', allowed: ['evidence_read'], audit: async () => {} });

  await assert.rejects(tools.evidence_read(JSON.parse('{"resource":7}')));
  checks.push('direct actual Devframe tool boundary rejects malformed caller input');
  await writeFile(resolve(evidence, 'summary.json'), JSON.stringify({ ok: true, store: process.env.FACTORY_PG_URL ? 'native PostgreSQL' : 'PGlite', count: checks.length, checks }, null, 2));
  console.log(JSON.stringify({ ok: true, count: checks.length, checks }));
} catch (error) { await writeFile(resolve(evidence, 'failure.json'), JSON.stringify({ error: String(error), stack: error instanceof Error ? error.stack : '', passed: checks }, null, 2));

  throw error; }
finally { await subject.close(); }
