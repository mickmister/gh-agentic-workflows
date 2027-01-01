import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import type { Ctx } from '@tanstack/workflow-core';
import { defineWorkflowRuntime, inMemoryWorkflowExecutionStore } from '@tanstack/workflow-runtime';
import { createToolBridgeCore } from '@tanstack/ai-sandbox';
import { opencodeText } from '@tanstack/ai-opencode';
import type { HarnessHost } from '@tanstack/ai-harness';
import type { PreviewProvision } from '../../agent-transport/preview.js';
import { provisionPreviewWorkspace } from '../../task-workspace/preview-provision.js';
import type { Candidate, DevelopPorts, Review } from './contracts.js';
import { createPreviewDevelop, createPreviewPorts } from './host.js';
import { createDevelopWorkflow } from './workflow.js';
import { createPreviewDevelopHost, type PreviewWorker } from './pilot.js';
import type { DevelopHost } from './cli.js';

// Same public MCP client + bridge dispatch seams as agent-transport/preview.test.ts.
// Only conversation responses are controlled. No SDK query or provider is launched.
const sdkRequire = createRequire(createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk'));
const { Client } = sdkRequire('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = sdkRequire('@modelcontextprotocol/sdk/inMemory.js');
const exec = promisify(execFile);
const toolEnv = { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' };
const positive = "const assert = require('node:assert/strict'); const sum = require('./sum.cjs'); assert.equal(sum(2, 3), 5);\n";
const repaired = "module.exports = (a, b) => a + b;\n";

async function files(root: string, prefix = ''): Promise<Record<string, string>> {
  const result: Record<string, string> = {};

  for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
    const path = join(prefix, entry.name);

    if (entry.isDirectory()) Object.assign(result, await files(root, path));
    else result[path] = createHash('sha256').update(await readFile(join(root, path))).digest('hex');
  }

  return result;
}

async function fixture(t: { after: (cleanup: () => Promise<void>) => void }, denyAuthority = false, omitSdkEnv = false, protection?: { available: boolean; calls: string[] }, pilot?: { runCli: (args: string[], startup: { developHost: DevelopHost }) => Promise<number>; mutate?: (result: any) => any; fault?: 'lost-ack' | 'symbolic' | 'identity' }) {
  const root = await mkdtemp(join(process.env.WIRE_EVIDENCE ?? tmpdir(), 'wire-develop-git-'));
  const source = join(root, 'source');
  const runsRoot = join(root, 'runs');

  await mkdir(source);
  await mkdir(runsRoot, { mode: 0o700 });
  let cwd = source;

  t.after(() => rm(root, { recursive: true, force: true }));
  const git = async (...args: string[]) => (await exec('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', ...args], {
    cwd, env: { ...toolEnv, HOME: '/nonexistent-wire-test', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0',
      GIT_AUTHOR_NAME: 'Offline test', GIT_AUTHOR_EMAIL: 'offline@localhost', GIT_COMMITTER_NAME: 'Offline test', GIT_COMMITTER_EMAIL: 'offline@localhost' },
  })).stdout.trim();

  await git('init', '-b', 'destination');
  await writeFile(join(cwd, 'sum.cjs'), 'module.exports = () => 0;\n');
  await writeFile(join(cwd, 'check.cjs'), positive);
  await git('add', '.');
  await git('commit', '-m', 'disposable baseline');
  const base = await git('rev-parse', 'HEAD');

  const sourceBefore = await files(source);
  const runId = 'combined-preview';
  const commits: string[] = [];
  const candidates: string[] = [];
  const sessionIds: string[] = [];
  const calls = { implement: 0, review: 0, openReview: 0, interview: 0, verify: 0 };
  const receipts = new Map<string, { candidate: Candidate; review: Review }>();
  const events: string[] = [];
  let mainRecorded = false;
  const setup = {
    source, runsRoot, base, repo: 'local/combined', tools: toolEnv, localCredentialFree: true as const,
    checks: [{ program: process.execPath, args: ['check.cjs'] }],
    async verifyReview(candidate: Candidate, review: Review) {
      calls.verify++;
      events.push('verify-review');
      const receipt = receipts.get(candidate.commit);

      assert.ok(receipt, 'only a completed independently dispatched approval has authority');
      assert.deepEqual(receipt, { candidate, review });
      assert.equal(await git('rev-parse', workspace.destination), base, 'no early integration');

      return !denyAuthority;
    },
  };
  let releaseAgents!: (value: PreviewProvision) => void;
  let releaseWorker!: (value: PreviewWorker) => void;
  let supplyWorkspace!: (value: Awaited<ReturnType<typeof provisionPreviewWorkspace>>) => void;
  const agentReady = new Promise<PreviewProvision>(resolve => { releaseAgents = resolve; });
  const workerReady = new Promise<PreviewWorker>(resolve => { releaseWorker = resolve; });
  const workspaceReady = new Promise<Awaited<ReturnType<typeof provisionPreviewWorkspace>>>(resolve => { supplyWorkspace = resolve; });
  let starts = 0;
  const host = createPreviewDevelopHost({ setup,
    agents: async value => {
      supplyWorkspace(value);
      const roles = await agentReady;

      if (pilot?.fault === 'lost-ack') {
        const integrate = value.workspace.integrate;

        value.workspace.integrate = async (...args) => {
          await integrate(...args);
          assert.equal(await git('rev-parse', value.destination), candidates[1]);

          throw Error('Publication acknowledgement lost');
        };
      }

      return roles;
    },
    worker: async request => { starts++;

 return (await workerReady)(request); },
  });
  const cliResult = pilot?.runCli(['run', 'develop', '--workspace', source, '--task', 'Pilot addition'], { developHost: host });
  const workspace = pilot ? await workspaceReady : await provisionPreviewWorkspace({ ...setup, runId });

  cwd = workspace.cwd;
  const input = { runId: workspace.pin.runId, workspace: cwd, task: 'Implement addition for positive and negative integers, with regression coverage' };
  const workerGit = async (env: Record<string, string>, ...args: string[]) => (await exec('/usr/bin/git', args, { cwd, env })).stdout.trim();
  const expectedImplementerEnv = structuredClone(workspace.launches.implementer.env);
  const provision: PreviewProvision = {
    isolation: 'established', cwd,
    implementer: { sessionId: 'original-claude', model: 'explicit-offline-claude', options: { tools: [], settingSources: [], cwd: workspace.launches.implementer.cwd, ...(omitSdkEnv ? {} : { env: structuredClone(workspace.launches.implementer.env) }) },
      async *query({ prompt, options }) {
        sessionIds.push(options.resume!);
        assert.equal(options.cwd, cwd);
        assert.equal(options.model, 'explicit-offline-claude');
        assert.deepEqual(options.env, expectedImplementerEnv, 'SDK environment is the captured provisioned launch, not caller options');

        if (options.resume === 'interview-claude') {
          assert.ok(mainRecorded);
          assert.deepEqual(options.tools, []);
          assert.deepEqual(options.mcpServers, {});
          calls.interview++;
          events.push('interview-implementer');
          yield { type: 'system', subtype: 'init', session_id: options.resume };
          yield { type: 'result', subtype: 'success', is_error: false, session_id: options.resume, result: 'Offline implementation retrospective' };

          return;
        }

        calls.implement++;
        events.push(`implement-${calls.implement}`);
        assert.equal(options.resume, 'original-claude');
        const binding = JSON.parse(prompt.split('Trusted admission: ')[1].split('\n')[0]);
        const payload = JSON.parse(prompt.split('Task input: ')[1]);

        assert.equal(payload.round, calls.implement);
        assert.equal(payload.work.base, base);
        assert.equal(payload.feedback, calls.implement === 1 ? '' : 'Negative inputs are wrong; add a negative-input regression');
        yield { type: 'system', subtype: 'init', session_id: options.resume };

        await writeFile(join(cwd, 'sum.cjs'), calls.implement === 1 ? 'module.exports = (a, b) => Math.abs(a + b);\n' : repaired);

        if (calls.implement === 2) await writeFile(join(cwd, 'check.cjs'), positive + 'assert.equal(sum(-2, -3), -5);\n');

        // Ordinary commits: exact provisioned launch environment, no identity overrides.
        await workerGit(options.env!, 'add', 'sum.cjs', 'check.cjs');
        await workerGit(options.env!, 'commit', '-m', `offline implementation ${calls.implement}`);
        assert.equal(await git('show', '-s', '--format=%an <%ae>', 'HEAD'), 'Preview Implementer <preview-implementer@localhost>');
        commits.push(await git('rev-parse', 'HEAD'));
        const client = new Client({ name: 'combined-offline', version: '1' });
        const [a, b] = InMemoryTransport.createLinkedPair();
        const server = options.mcpServers!.preview as { instance: { connect: (transport: unknown) => Promise<void> } };

        await server.instance.connect(a);
        await client.connect(b);

        try {
          const advertised = await client.listTools();

          assert.equal(advertised.tools[0].name, 'submit_implementation');
          const submitted = await client.callTool({ name: 'submit_implementation', arguments: { ...binding,
            result: { taskId: input.runId, changes: [{ repo: workspace.pin.repo, base, commits: [...commits] }] },
          }, _meta: { 'claudecode/toolUseId': `combined-${calls.implement}` } });

          assert.notEqual(submitted.isError, true);
        } finally {
          await client.close();
        }

        yield { type: 'result', subtype: 'success', is_error: false, session_id: options.resume, result: 'Text is not the Changes result' };
      } },
    reviewer: { sessionId: 'original-opencode', model: 'explicit-offline-opencode', adapter: opencodeText('explicit-offline-opencode', { directory: workspace.launches.reviewer.cwd }),
      host: { async open(harness: any) {
        const interview = harness.name === 'preview-reviewer-interview';

        if (!interview) calls.openReview++;
        else assert.deepEqual(harness.tools, []);

        return { send(prompt: string) {
          const id = interview ? 'native-interview' : `native-review-${calls.review + 1}`;
          const operation = Promise.resolve().then(async () => {
            const sessionId = interview ? 'interview-opencode' : 'original-opencode';
            const context = { run: { runId: id } };
            const middleware = harness.middleware[0];
            const configured = middleware.onConfig({}, { modelOptions: {} });

            assert.equal(configured.modelOptions.sessionId, sessionId);
            sessionIds.push(sessionId);
            middleware.onChunk({ context }, { type: 'CUSTOM', name: 'opencode.session-id', value: { sessionId } });

            if (interview) {
              assert.ok(mainRecorded);
              assert.equal(await git('rev-parse', workspace.destination), denyAuthority ? base : candidates[1]);
              calls.interview++;
              events.push('interview-reviewer');

              return { text: 'Offline review retrospective' };
            }

            calls.review++;
            events.push(`review-${calls.review}`);
            const binding = JSON.parse(prompt.split('Trusted admission: ')[1].split('\n')[0]);
            const payload = JSON.parse(prompt.split('Task input: ')[1]);
            const candidate: Candidate = payload.candidate;

            assert.equal(binding.candidate, candidate.commit);
            assert.equal(payload.check.ok, true, 'real automated checks passed before review');
            assert.equal(payload.check.commit, candidate.commit);
            assert.equal(await git('show', '-s', '--format=%P', candidate.commit), base);
            assert.equal(await git('rev-parse', `${candidate.commit}^{tree}`), await git('rev-parse', 'HEAD^{tree}'));
            assert.deepEqual(candidate.changes.changes[0].commits, commits);
            assert.equal(await git('rev-parse', workspace.destination), base);
            candidates.push(candidate.commit);
            // Independent reviewer inspects the actual candidate behavior, not turn text.
            const negative = (await exec(process.execPath, ['-e', "console.log(require('./sum.cjs')(-2,-3))"], { cwd: workspace.launches.reviewer.cwd, env: workspace.launches.reviewer.env })).stdout.trim();

            assert.equal(negative, calls.review === 1 ? '5' : '-5');
            const review: Review = { decision: calls.review === 1 ? 'revise' : 'approve', commit: candidate.commit,
              feedback: calls.review === 1 ? 'Negative inputs are wrong; add a negative-input regression' : 'Exact squash reviewed' };
            const bridge = createToolBridgeCore(harness.tools, { threadId: 'combined-review', context });

            assert.equal(bridge.listTools()[0].name, 'submit_review');
            const result = await bridge.callTool('submit_review', { ...binding, result: review });

            assert.notEqual(result.isError, true);

            if (review.decision === 'approve') receipts.set(candidate.commit, structuredClone({ candidate, review }));

            return { text: 'Text is not approval' };
          });

          return Object.assign(operation, { id, status: () => 'completed', cancel: async () => {} });
        } };
      } } as unknown as Pick<HarnessHost, 'open'> },
    interviews: { implementerSessionId: 'interview-claude', reviewerSessionId: 'interview-opencode' },
  };
  const assembly = protection ? (() => {
    const ports = createPreviewPorts({ workspace, agents: provision });

    // Test-only caller-owned admission check. This is not the S3 protector.
    const protect = <A extends unknown[], R>(name: string, call: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
      protection.calls.push(name);

      if (!protection.available) throw Error('Caller protection unavailable');

      events.push(`protected-${name}`);

      return call(...args);
    };

    const protectedPorts: DevelopPorts = {
      workspace: {
        prepare: protect('prepare', ports.workspace.prepare),
        candidate: protect('candidate', ports.workspace.candidate),
        check: protect('check', ports.workspace.check),
        integrate: protect('integrate', ports.workspace.integrate),
      },
      agents: {
        implement: protect('implement', ports.agents.implement),
        review: protect('review', ports.agents.review),
        interview: protect('interview', ports.agents.interview),
      },
    };

    return { workflow: createDevelopWorkflow(protectedPorts) };
  })() : createPreviewDevelop({ workspace, agents: provision });
  const handler = assembly.workflow.handler;
  const runtime = defineWorkflowRuntime({ store: inMemoryWorkflowExecutionStore(), telemetry: false, workflows: {
    develop: { version: 'v1', load: async () => ({ ...assembly.workflow, handler: async ctx => {
      const observed: Ctx['step'] = async (id, fn, options) => {
        const value = await ctx.step(id, fn, options);

        if (id === 'record-main') {
          mainRecorded = true;
          events.push('record-main');
        }

        return value;
      };

      const output = await handler({ ...ctx, step: observed });

      await ctx.waitForEvent('finish', { id: 'offline-replay-boundary' });

      return output;
    } }) },
  } });

  if (pilot) {
    releaseAgents(provision);
    releaseWorker(async request => {
      assert.equal(request.runId, workspace.pin.runId);
      assert.equal(request.workflowId, 'develop');
      assert.equal(request.input.workspace, cwd);
      assert.notEqual(request.input.workspace, source);

      const definition = createDevelopWorkflow(request.ports);
      const native = defineWorkflowRuntime({ store: inMemoryWorkflowExecutionStore(), telemetry: false,
        workflows: { develop: { version: 'v1', load: async () => ({ ...definition, handler: async ctx => {
          const observed: Ctx['step'] = async (id, fn, options) => {
            const value = await ctx.step(id, fn, options);

            if (id === 'record-main') mainRecorded = true;

            return value;
          };

          return definition.handler({ ...ctx, step: observed });
        } }) } } });
      const result = await native.startRun({ workflowId: request.workflowId, runId: request.runId, input: request.input });

      if (pilot.fault === 'lost-ack') {
        assert.equal(result.kind, 'completed');
        assert.equal((result.run!.output as { main: { status: string } }).main.status, 'blocked', 'native workflow journals caught integration exception');
      }

      if (pilot.fault === 'identity') {
        workspace.cwd = '/wrong/cwd';
        workspace.destination = 'refs/heads/wrong';
        workspace.pin.runId = 'wrong-run';
        request.input.runId = 'wrong-input';
      }

      if (pilot.fault === 'symbolic') {
        await git('update-ref', 'refs/heads/substitute', candidates[1]);
        await git('symbolic-ref', `refs/heads/preview-staging/${request.runId}`, 'refs/heads/substitute');
        assert.equal(await git('rev-parse', `refs/heads/preview-staging/${request.runId}`), candidates[1]);
      }

      return pilot.mutate ? pilot.mutate(result) : result;
    });
  }

  return { root, source, sourceBefore, cwd, git, base, input, runtime, commits, candidates, calls, events, sessionIds, workspace, provision, cliResult, host, starts: () => starts };
}

test('compiled CLI pilot provisions generated identity and validates real approved staging outcome without interview disclosure', async t => {
  const compiled = new URL('../../../dist/alohak/lib/cli.js', import.meta.url).href;
  const { runCli } = await import(compiled);
  const mutations = [
    undefined,
    (result: any) => ({ ...result, run: { ...result.run, runId: 'wrong-run' } }),
    (result: any) => ({ ...result, run: { ...result.run, workflowId: 'wrong-workflow' } }),
    (result: any) => ({ ...result, kind: 'paused' }),
    (result: any) => ({ ...result, run: { ...result.run, status: 'running' } }),
    (result: any) => ({ ...result, run: { ...result.run, output: { main: { status: 'integrated', commit: '9'.repeat(40) } } } }),
    (result: any) => ({ ...result, run: { ...result.run, output: { main: { status: 'blocked' } } } }),
    () => { throw Error('private uncertain worker failure'); },
  ];

  for (const [index, mutate] of mutations.entries()) {
    const lines: string[] = [];
    const log = console.log;

    console.log = value => { lines.push(String(value)); };

    let f: Awaited<ReturnType<typeof fixture>>;

    try {
      f = await fixture(t, false, true, undefined, { runCli, mutate });
      assert.equal(await f.cliResult, index === 0 ? 0 : 1);
    } finally {
      console.log = log;
    }

    assert.equal(f!.starts(), 1);
    assert.equal(lines.length, 1);
    const result = JSON.parse(lines[0]);

    assert.deepEqual(result, index === 0 ? { runId: f!.workspace.pin.runId, status: 'integrated', commit: f!.candidates[1] } : { runId: f!.workspace.pin.runId, status: 'unknown' });
    assert.equal(f!.calls.verify, 1);
    assert.equal(f!.calls.review, 2);
    assert.equal(f!.calls.interview, 2);
    assert.equal(await f!.git('rev-parse', f!.workspace.destination), f!.candidates[1]);
    assert.deepEqual(await files(f!.source), f!.sourceBefore);
    const before = await files(f!.root);

    assert.deepEqual(await f!.host({ runId: 'repeat', workspace: f!.source, task: 'do not resend' }), { runId: 'repeat', status: 'unknown' });
    assert.equal(f!.starts(), 1);
    assert.deepEqual(await files(f!.root), before);
  }
});

test('compiled pilot preserves original identity and refuses lost publication acknowledgement or symbolic staging substitution', async t => {
  const { runCli } = await import(new URL('../../../dist/alohak/lib/cli.js', import.meta.url).href);

  for (const fault of ['lost-ack', 'symbolic', 'identity'] as const) {
    const lines: string[] = [];
    const log = console.log;

    console.log = value => { lines.push(String(value)); };

    let f: Awaited<ReturnType<typeof fixture>>;

    try {
      f = await fixture(t, false, true, undefined, { runCli, fault });
      assert.equal(await f.cliResult, fault === 'identity' ? 0 : 1);
    } finally {
      console.log = log;
    }

    const result = JSON.parse(lines[0]);

    assert.equal(result.status, fault === 'identity' ? 'integrated' : 'unknown');
    assert.equal(result.runId, f!.input.runId);
    assert.equal(f!.starts(), 1);
    assert.equal(f!.calls.verify, 1);
    assert.equal(await f!.git('rev-parse', `refs/heads/preview-staging/${result.runId}`), f!.candidates[1]);
    assert.deepEqual(await files(f!.source), f!.sourceBefore);
    const before = await files(f!.root);

    assert.equal((await f!.host({ runId: 'retry-denied', workspace: f!.source, task: 'no retry' })).status, 'unknown');
    assert.equal(f!.starts(), 1);
    assert.deepEqual(await files(f!.root), before);
  }
});

test('compiled CLI pilot projects native blocked outcome without publication', async t => {
  const { runCli } = await import(new URL('../../../dist/alohak/lib/cli.js', import.meta.url).href);
  const lines: string[] = [];
  const log = console.log;

  console.log = value => { lines.push(String(value)); };

  let f: Awaited<ReturnType<typeof fixture>>;

  try {
    f = await fixture(t, true, true, undefined, { runCli });
    assert.equal(await f.cliResult, 1);
  } finally {
    console.log = log;
  }

  assert.deepEqual(JSON.parse(lines[0]), { runId: f!.workspace.pin.runId, status: 'blocked' });
  assert.equal(f!.starts(), 1);
  assert.equal(await f!.git('rev-parse', f!.workspace.destination), f!.base);
  assert.deepEqual(await files(f!.source), f!.sourceBefore);
});

test('combined native preview: real Git repair, typed submissions, exact squash fast-forward, separate interviews and effect-free replay', async t => {
  const f = await fixture(t);
  const started = await f.runtime.startRun({ workflowId: 'develop', runId: f.input.runId, input: f.input });

  assert.equal(started.kind, 'paused');
  assert.equal(f.calls.implement, 2);
  assert.equal(f.calls.review, 2);
  assert.equal(f.calls.openReview, 1, 'reviewer session is reused across repairs');
  assert.equal(f.calls.verify, 1);
  assert.equal(f.calls.interview, 2);
  assert.deepEqual(f.sessionIds, ['original-claude', 'original-opencode', 'original-claude', 'original-opencode', 'interview-claude', 'interview-opencode']);
  assert.deepEqual(f.events, ['implement-1', 'review-1', 'implement-2', 'review-2', 'verify-review', 'record-main', 'interview-implementer', 'interview-reviewer']);
  assert.notEqual(f.candidates[0], f.candidates[1]);
  assert.equal(f.workspace.destination, `refs/heads/preview-staging/${f.input.runId}`);
  assert.equal(await f.git('rev-parse', '--symbolic-full-name', 'HEAD'), 'HEAD', 'worker remains detached');
  assert.equal(await f.git('rev-parse', f.workspace.destination), f.candidates[1]);
  assert.equal(await f.git('show', '-s', '--format=%P', f.workspace.destination), f.base);
  assert.equal(await f.git('rev-list', '--count', `${f.base}..${f.workspace.destination}`), '1');
  assert.equal(await f.git('rev-list', '--count', `${f.base}..HEAD`), '2');
  assert.equal(await f.git('rev-parse', `${f.workspace.destination}^{tree}`), await f.git('rev-parse', 'HEAD^{tree}'));
  assert.equal(await f.git('show', `${f.workspace.destination}:sum.cjs`), repaired.trim());
  assert.equal(await f.git('status', '--porcelain'), '');
  assert.deepEqual(await files(f.source), f.sourceBefore, 'source repo is untouched including metadata');
  const beforeFiles = await files(f.root);
  const beforeCalls = structuredClone(f.calls);
  const beforeSessions = [...f.sessionIds];
  const resumed = await f.runtime.deliverSignal({ runId: f.input.runId, signalId: 'finish-once', name: 'finish', payload: {} });

  assert.equal(resumed.kind, 'completed');
  assert.deepEqual(resumed.run!.output, { main: { status: 'integrated', commit: f.candidates[1] }, interviews: [
    { role: 'implementer', status: 'completed', response: 'Offline implementation retrospective' },
    { role: 'reviewer', status: 'completed', response: 'Offline review retrospective' },
  ] });
  assert.deepEqual(f.calls, beforeCalls, 'all completed native operations replay without new turns or authority calls');
  assert.deepEqual(f.sessionIds, beforeSessions);
  assert.deepEqual(await files(f.root), beforeFiles, 'no worktree, ref, reflog, index or object mutations on replay');
});

test('extracted ports support caller protection before one native definition, with ordered real effects and replay', async t => {
  const protection = { available: true, calls: [] as string[] };
  const f = await fixture(t, false, false, protection);
  const started = await f.runtime.startRun({ workflowId: 'develop', runId: f.input.runId, input: f.input });

  assert.equal(started.kind, 'paused');
  assert.deepEqual(protection.calls, ['prepare', 'implement', 'candidate', 'check', 'review', 'implement', 'candidate', 'check', 'review', 'integrate', 'interview', 'interview']);
  assert.deepEqual(f.events, [
    'protected-prepare', 'protected-implement', 'implement-1', 'protected-candidate', 'protected-check', 'protected-review', 'review-1',
    'protected-implement', 'implement-2', 'protected-candidate', 'protected-check', 'protected-review', 'review-2',
    'protected-integrate', 'verify-review', 'record-main', 'protected-interview', 'interview-implementer', 'protected-interview', 'interview-reviewer',
  ]);
  assert.equal(f.calls.verify, 1);
  assert.equal(f.calls.openReview, 1);
  assert.equal(await f.git('rev-parse', f.workspace.destination), f.candidates[1]);
  assert.equal(await f.git('show', '-s', '--format=%P', f.workspace.destination), f.workspace.pin.base);
  assert.equal(f.workspace.pin.runId, f.input.runId);
  assert.equal(f.workspace.pin.cwd, f.input.workspace);
  assert.deepEqual(await files(f.source), f.sourceBefore);
  const before = await files(f.root);
  const calls = structuredClone(f.calls);
  const protectedCalls = [...protection.calls];

  // Replay may read completed native results even when fresh effects are denied.
  protection.available = false;
  const result = await f.runtime.deliverSignal({ runId: f.input.runId, signalId: 'finish-protected', name: 'finish', payload: {} });
  const output = result.run!.output as { main: { status: string; commit: string } };

  assert.equal(result.kind, 'completed');
  assert.deepEqual(output.main, { status: 'integrated', commit: f.candidates[1] });
  assert.deepEqual(protection.calls, protectedCalls);
  assert.deepEqual(f.calls, calls);
  assert.deepEqual(await files(f.root), before);
});

test('unavailable caller protection blocks before bound workspace or roles and remains effect-free on replay', async t => {
  const protection = { available: false, calls: [] as string[] };
  const f = await fixture(t, false, false, protection);
  const before = await files(f.root);

  assert.equal((await f.runtime.startRun({ workflowId: 'develop', runId: f.input.runId, input: f.input })).kind, 'paused');
  assert.deepEqual(protection.calls, ['prepare']);
  assert.deepEqual(f.calls, { implement: 0, review: 0, openReview: 0, interview: 0, verify: 0 });
  assert.deepEqual(await files(f.root), before);
  const result = await f.runtime.deliverSignal({ runId: f.input.runId, signalId: 'finish-unavailable', name: 'finish', payload: {} });
  const output = result.run!.output as { main: { status: string; reason: string }; interviews: unknown[] };

  assert.equal(result.kind, 'completed');
  assert.equal(output.main.status, 'blocked');
  assert.match(output.main.reason, /Caller protection unavailable/);
  assert.deepEqual(output.interviews, []);
  assert.deepEqual(protection.calls, ['prepare']);
  assert.deepEqual(await files(f.root), before);
});

test('combined host refuses publication without independent authority, records blocked main before interviews', async t => {
  const f = await fixture(t, true);

  assert.equal((await f.runtime.startRun({ workflowId: 'develop', runId: f.input.runId, input: f.input })).kind, 'paused');
  assert.equal(await f.git('rev-parse', f.workspace.destination), f.base);
  assert.equal(f.calls.verify, 1);
  assert.equal(f.calls.interview, 2);
  assert.deepEqual(await files(f.source), f.sourceBefore);
  const before = await files(f.root);
  const beforeCalls = structuredClone(f.calls);
  const resumed = await f.runtime.deliverSignal({ runId: f.input.runId, signalId: 'finish-blocked', name: 'finish', payload: {} });
  const output = resumed.run!.output as { main: { status: string; reason: string } };

  assert.equal(resumed.kind, 'completed');
  assert.equal(output.main.status, 'blocked');
  assert.match(output.main.reason, /Unverified or stale review/);
  assert.deepEqual(f.calls, beforeCalls);
  assert.deepEqual(await files(f.root), before);
});

test('bound provisioning rejects changed run, workspace or base before role turns', async t => {
  for (const mismatch of ['run', 'workspace', 'base'] as const) {
    const f = await fixture(t);
    const input = { ...f.input };

    if (mismatch === 'run') input.runId = 'different-run';

    if (mismatch === 'workspace') input.workspace = f.source;

    const workspace = mismatch === 'base' ? { ...f.workspace, pin: { ...f.workspace.pin, base: '0'.repeat(40) } } : f.workspace;
    const { workflow } = createPreviewDevelop({ workspace, agents: f.provision });
    const runtime = defineWorkflowRuntime({ store: inMemoryWorkflowExecutionStore(), telemetry: false,
      workflows: { develop: { version: 'v1', load: async () => workflow } } });
    const before = await files(f.root);
    const result = await runtime.startRun({ workflowId: 'develop', runId: input.runId, input });
    const output = result.run!.output as { main: { status: string; reason: string }; interviews: unknown[] };

    assert.equal(result.kind, 'completed');
    assert.equal(output.main.status, 'blocked');
    assert.match(output.main.reason, /Provisioned .*mismatch/);
    assert.deepEqual(output.interviews, []);
    assert.equal(f.calls.implement, 0);
    assert.equal(f.calls.openReview, 0);
    assert.equal(f.calls.interview, 0);
    assert.deepEqual(await files(f.root), before);
  }
});

test('provisioned environment is captured for SDK turns and interviews even when env is omitted', async t => {
  for (const omitSdkEnv of [false, true]) {
    const f = await fixture(t, false, omitSdkEnv);

    // Mutate both original sources after assembly: neither may alter SDK launch.
    f.workspace.launches.implementer.env.HOME = '/different-run/home';
    f.workspace.launches.implementer.env.TMPDIR = '/different-run/tmp';
    f.provision.implementer.options.env = { HOME: '/caller/replacement' };
    f.provision.implementer.options.cwd = '/caller/replacement';
    const started = await f.runtime.startRun({ workflowId: 'develop', runId: f.input.runId, input: f.input });

    assert.equal(started.kind, 'paused');
    assert.equal(f.calls.implement, 2, 'ordinary commits succeeded using captured launch options');
    assert.equal(f.calls.interview, 2);
    const before = await files(f.root);
    const calls = structuredClone(f.calls);
    const result = await f.runtime.deliverSignal({ runId: f.input.runId, signalId: 'finish-env', name: 'finish', payload: {} });
    const output = result.run!.output as { main: { status: string } };

    assert.equal(result.kind, 'completed');
    assert.equal(output.main.status, 'integrated');
    assert.deepEqual(f.calls, calls);
    assert.deepEqual(await files(f.root), before);
    assert.deepEqual(await files(f.source), f.sourceBefore);
  }
});

test('conflicting supplied SDK launch settings reject before roles or Git mutation', async t => {
  const f = await fixture(t);
  const before = await files(f.root);
  const originalEnv = f.workspace.launches.implementer.env;
  const options = f.provision.implementer.options;

  for (const conflict of [
    { env: { ...originalEnv, HOME: '/other-run/home' } },
    { env: { ...originalEnv, EXTRA: 'unprovisioned' } },
    { env: {} },
    { cwd: '/other-run/workspace' },
  ]) {
    assert.throws(() => createPreviewDevelop({ workspace: f.workspace, agents: { ...f.provision,
      implementer: { ...f.provision.implementer, options: { ...options, ...conflict } },
    } }), /Conflicting implementer launch settings/);
  }

  assert.deepEqual(f.calls, { implement: 0, review: 0, openReview: 0, interview: 0, verify: 0 });
  assert.deepEqual(await files(f.root), before);
});

test('assembly rejects mismatched provisioning without turns or Git effects', async t => {
  const f = await fixture(t);
  const before = await files(f.cwd);

  assert.throws(() => createPreviewDevelop({ workspace: f.workspace, agents: { ...f.provision, cwd: '/different/repo' } }), /Matching trusted/);
  assert.throws(() => createPreviewDevelop(undefined as never), /Matching trusted/);
  assert.throws(() => createPreviewDevelop({ workspace: { ...f.workspace, pin: { ...f.workspace.pin, cwd: '/different/repo' } }, agents: f.provision }), /Matching trusted/);
  assert.equal(f.calls.implement, 0);
  assert.equal(f.calls.review, 0);
  assert.deepEqual(await files(f.cwd), before);
});
