import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Ctx } from '@tanstack/workflow-core';
import { defineWorkflowRuntime, inMemoryWorkflowExecutionStore } from '@tanstack/workflow-runtime';
import { createDevelopWorkflow } from './workflow.js';
import type { Candidate, Changes, DevelopPorts, Work } from './contracts.js';

const sha = (n: number) => n.toString(16).padStart(40, '0');
const input = { runId: 'local-task', workspace: '/disposable/repo', task: 'Fix parser and add regression coverage' };
const work: Work = { runId: input.runId, cwd: '/disposable/task', repo: 'local/repo', base: sha(1) };

// Only external effects are doubled. Workflow, journal, native signals and replay are real.
function fixture() {
  const calls: string[] = [];
  const feedback: string[] = [];
  let candidate: Candidate;
  const ports: DevelopPorts = {
    workspace: {
      async prepare(value) { assert.deepEqual(value, input); calls.push('prepare');

 return work; },
      async candidate(w, changes) {
        calls.push('candidate');
        candidate = { work: w, changes, commit: sha(100 + changes.changes[0].commits.length) };

        return candidate;
      },
      async check(value) { calls.push('check');

 return { ok: true, commit: value.commit, summary: 'Regression suite passes' }; },
      async integrate(value, check, review) {
        calls.push('integrate');
        assert.equal(value.commit, candidate.commit);
        assert.equal(check.commit, value.commit);
        assert.equal(review.commit, value.commit);
        assert.equal(review.decision, 'approve');

        return { commit: value.commit };
      },
    },
    agents: {
      async implement(value, signal) {
        assert.ok(signal instanceof AbortSignal);
        calls.push(`implement-${value.round}`);
        feedback.push(value.feedback);

        return { taskId: work.runId, changes: [{ repo: work.repo, base: work.base, commits: Array.from({ length: value.round }, (_, i) => sha(i + 2)) }] };
      },
      async review(value, signal) {
        assert.ok(signal instanceof AbortSignal);
        calls.push(`review-${value.round}`);

        return { commit: value.candidate.commit, decision: value.round === 1 ? 'revise' : 'approve', feedback: 'Cover empty input too' };
      },
      async interview(value) { calls.push(`interview-${value.role}`);

 return `${value.role} retrospective`; },
    },
  };

  return { ports, calls, feedback };
}

async function execute(ports: DevelopPorts, options: { maxRounds?: number } = {}) {
  const workflow = createDevelopWorkflow(ports, options);
  const runtime = defineWorkflowRuntime({ store: inMemoryWorkflowExecutionStore(), telemetry: false,
    workflows: { develop: { version: 'v1', load: async () => workflow } } });
  const result = await runtime.startRun({ workflowId: 'develop', runId: input.runId, input });

  assert.equal(result.kind, 'completed');

  return result.run!.output as { main: { status: string; reason?: string; commit?: string }; interviews: Array<{ role: string; status: string }> };
}

test('native develop repairs in the original work, preserves series, integrates only reviewed squash and replays without effects', async () => {
  const f = fixture();
  const workflow = createDevelopWorkflow(f.ports);
  const baseHandler = workflow.handler;
  const runtime = defineWorkflowRuntime({ store: inMemoryWorkflowExecutionStore(), telemetry: false, workflows: {
    develop: { version: 'v1', load: async () => ({ ...workflow, handler: async ctx => {
      const output = await baseHandler(ctx);

      await ctx.waitForEvent('finish', { id: 'test-replay-boundary' });

      return output;
    } }) },
  } });
  const started = await runtime.startRun({ workflowId: 'develop', runId: input.runId, input });

  assert.equal(started.kind, 'paused');
  assert.deepEqual(f.feedback, ['', 'Cover empty input too']);
  assert.deepEqual(f.calls, ['prepare', 'implement-1', 'candidate', 'check', 'review-1', 'implement-2', 'candidate', 'check', 'review-2', 'integrate', 'interview-implementer', 'interview-reviewer']);
  const before = [...f.calls];
  const resumed = await runtime.deliverSignal({ runId: input.runId, signalId: 'finish-once', name: 'finish', payload: {} });

  assert.equal(resumed.kind, 'completed');
  assert.deepEqual(resumed.run!.output, { main: { status: 'integrated', commit: sha(102) }, interviews: [
    { role: 'implementer', status: 'completed', response: 'implementer retrospective' },
    { role: 'reviewer', status: 'completed', response: 'reviewer retrospective' },
  ] });
  assert.deepEqual(f.calls, before);
});

test('failed checks repair before independent review; configured exhaustion blocks integration', async () => {
  const f = fixture();

  f.ports.workspace.check = async candidate => ({ ok: false, commit: candidate.commit, summary: 'Empty input crashes' });
  const output = await execute(f.ports, { maxRounds: 2 });

  assert.equal(output.main.status, 'blocked');
  assert.deepEqual(f.feedback, ['', 'Empty input crashes']);
  assert.ok(!f.calls.some(call => call.startsWith('review-') || call === 'integrate'));
  assert.deepEqual(output.interviews, [{ role: 'implementer', status: 'completed', response: 'implementer retrospective' }]);
});

test('stale evidence, missing structured output and lost commit series fail closed', async () => {
  for (const mode of ['stale-check', 'stale-review', 'missing', 'lost-series', 'wrong-candidate'] as const) {
    const f = fixture();

    if (mode === 'stale-check') f.ports.workspace.check = async () => ({ ok: true, commit: sha(999), summary: '' });

    if (mode === 'stale-review') f.ports.agents.review = async () => ({ decision: 'approve', commit: sha(999), feedback: '' });

    if (mode === 'missing') f.ports.agents.implement = async () => undefined as unknown as Changes;

    if (mode === 'lost-series') {
      const original = f.ports.agents.implement;

      f.ports.agents.implement = async (value, signal) => {
        const changes = await original(value, signal);

        if (value.round === 2) changes.changes[0].commits = [sha(99)];

        return changes;
      };
    }

    if (mode === 'wrong-candidate') {
      const original = f.ports.workspace.candidate;

      f.ports.workspace.candidate = async (w, changes) => ({ ...await original(w, changes), work: { ...w, base: sha(999) } });
    }

    const output = await execute(f.ports);

    assert.equal(output.main.status, 'blocked', mode);
    assert.ok(!f.calls.includes('integrate'), mode);
    assert.ok(output.interviews.some(value => value.role === 'implementer'), mode);
  }
});

test('uncertain integration is called once; main is recorded before interviews and interview failure does not replace it', async () => {
  const f = fixture();
  let integrations = 0;
  const workflow = createDevelopWorkflow(f.ports);
  const handler = workflow.handler;
  const store = inMemoryWorkflowExecutionStore();
  let mainRecorded = false;

  f.ports.workspace.integrate = async () => { integrations++;

 throw Error('Uncertain write'); };

  f.ports.agents.interview = async ({ role }) => {
    const run = await store.loadRun(input.runId);

    assert.ok(run, 'native run is persisted before interviews');
    assert.ok(mainRecorded, 'native record-main step completed before interview call');
    f.calls.push(`interview-${role}`);

    if (role === 'implementer') throw Error('Interview unavailable');

    return 'reviewer retrospective';
  };

  const runtime = defineWorkflowRuntime({ store, telemetry: false, workflows: {
    develop: { version: 'v1', load: async () => ({ ...workflow, handler: async ctx => {
      const observedStep: Ctx['step'] = async (id, fn, options) => {
        const value = await ctx.step(id, fn, options);

        if (id === 'record-main') mainRecorded = true;

        return value;
      };

      const output = await handler({ ...ctx, step: observedStep });

      await ctx.waitForEvent('finish', { id: 'after-failure' });

      return output;
    } }) },
  } });

  assert.equal((await runtime.startRun({ workflowId: 'develop', runId: input.runId, input })).kind, 'paused');
  const before = [...f.calls];
  const result = await runtime.deliverSignal({ runId: input.runId, signalId: 'resume-failed', name: 'finish', payload: {} });
  const output = result.run!.output as Awaited<ReturnType<typeof execute>>;

  assert.equal(result.kind, 'completed');
  assert.equal(output.main.status, 'blocked');
  assert.match(output.main.reason!, /Uncertain write/);
  assert.deepEqual(output.interviews.map(value => value.status), ['failed', 'completed']);
  assert.equal(integrations, 1);
  assert.deepEqual(f.calls, before);
});

test('base-only candidate is blocked before checks, review or integration', async () => {
  const f = fixture();
  const original = f.ports.workspace.candidate;

  f.ports.workspace.candidate = async (w, changes) => ({ ...await original(w, changes), commit: w.base });
  const output = await execute(f.ports);

  assert.equal(output.main.status, 'blocked');
  assert.match(output.main.reason!, /original base/);
  assert.ok(!f.calls.includes('check'));
  assert.ok(!f.calls.some(call => call.startsWith('review-')));
  assert.equal(f.calls.filter(call => call === 'integrate').length, 0);
});

test('mutating check or reviewer arguments cannot substitute an unchecked candidate', async () => {
  for (const stage of ['check', 'review'] as const) {
    const f = fixture();

    if (stage === 'check') f.ports.workspace.check = async candidate => {
      candidate.commit = sha(444);
      candidate.work.base = sha(555);

      return { ok: true, commit: candidate.commit, summary: 'Substituted candidate' };
    };

    if (stage === 'review') f.ports.agents.review = async ({ candidate, check }) => {
      candidate.commit = sha(444);
      check.commit = candidate.commit;
      check.ok = true;

      return { decision: 'approve', commit: candidate.commit, feedback: '' };
    };

    const output = await execute(f.ports);

    assert.equal(output.main.status, 'blocked', stage);
    assert.match(output.main.reason!, /Stale (check|review) commit/);
    assert.equal(f.calls.filter(call => call === 'integrate').length, 0, stage);
  }
});

test('retained port outputs and nested input mutations cannot alter validated integration evidence', async () => {
  const f = fixture();
  let returnedWork: Work;
  let returnedChanges: Changes;
  let returnedCandidate: Candidate;
  let returnedCheck: { ok: boolean; commit: string; summary: string };
  let returnedReview: { decision: 'approve'; commit: string; feedback: string };
  const originalImplement = f.ports.agents.implement;
  let integrations = 0;

  f.ports.workspace.prepare = async value => {
    value.runId = 'changed-input';
    returnedWork = { ...work };

    return returnedWork;
  };

  f.ports.agents.implement = async (value, signal) => {
    returnedWork.base = sha(900);
    assert.deepEqual(value.work, work, 'prepare output was detached');
    returnedChanges = await originalImplement(value, signal);
    value.work.base = sha(901);

    return returnedChanges;
  };

  f.ports.workspace.candidate = async (w, changes) => {
    returnedChanges.changes[0].commits[0] = sha(902);
    assert.equal(changes.changes[0].commits[0], sha(2), 'implement output was detached');
    returnedCandidate = { work: structuredClone(w), changes: structuredClone(changes), commit: sha(101) };
    w.base = sha(903);
    changes.changes[0].commits[0] = sha(904);

    return returnedCandidate;
  };

  f.ports.workspace.check = async candidate => {
    returnedCandidate.commit = sha(905);
    returnedCandidate.work.base = sha(906);
    assert.equal(candidate.commit, sha(101), 'candidate output was detached');
    returnedCheck = { ok: true, commit: candidate.commit, summary: 'Checked original squash' };
    candidate.commit = sha(907);

    return returnedCheck;
  };

  f.ports.agents.review = async ({ candidate, check }) => {
    returnedCheck.commit = sha(908);
    returnedCheck.ok = false;
    assert.equal(check.commit, sha(101), 'check output was detached');
    assert.equal(check.ok, true);
    assert.equal(candidate.commit, sha(101), 'check input mutation was isolated');
    returnedReview = { decision: 'approve', commit: candidate.commit, feedback: '' };
    candidate.commit = sha(909);
    check.commit = sha(910);

    return returnedReview;
  };

  f.ports.workspace.integrate = async (candidate, check, review) => {
    integrations++;
    returnedReview.commit = sha(911);
    assert.equal(candidate.commit, sha(101));
    assert.deepEqual(candidate.work, work);
    assert.equal(candidate.changes.changes[0].commits[0], sha(2));
    assert.equal(check.commit, sha(101));
    assert.equal(check.ok, true);
    assert.equal(review.commit, sha(101));
    assert.equal(review.decision, 'approve');
    candidate.commit = sha(912);
    check.commit = sha(913);
    review.commit = sha(914);

    return { commit: sha(101) };
  };

  const output = await execute(f.ports);

  assert.deepEqual(output.main, { status: 'integrated', commit: sha(101) });
  assert.equal(integrations, 1);
});

test('integration result is checked against original SHA even when integration mutates its argument', async () => {
  const f = fixture();
  let integrations = 0;

  f.ports.workspace.integrate = async candidate => {
    integrations++;
    candidate.commit = sha(444);

    return { commit: candidate.commit };
  };

  const output = await execute(f.ports);

  assert.equal(output.main.status, 'blocked');
  assert.match(output.main.reason!, /Integrated commit mismatch/);
  assert.equal(integrations, 1, 'post-effect mismatch cannot undo an already attempted integration');
});

test('missing production wiring and invalid configuration are rejected without a workflow run', () => {
  assert.throws(() => createDevelopWorkflow(undefined as unknown as DevelopPorts), /unavailable/);
  assert.throws(() => createDevelopWorkflow(fixture().ports, { maxRounds: 0 }), /positive/);
});
