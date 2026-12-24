import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { launchNativeEngine } from '../../workflow-runtime/src/native-engine-launch.ts';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import type { Admission, Versioned } from '../src/admission.ts';
import { digest } from '../src/admission.ts';
import { createLocalHost } from '../../workflow-runtime/src/local-host.ts';
import { localProfile } from '../../workflow-runtime/src/local-profile.ts';
import { serveLocalHttp } from '../../workflow-runtime/src/local-http.ts';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

test('production-shaped full profile starts actual host and SDK boundary with trusted injected stores', async () => {
  const root = await mkdtemp(join(tmpdir(), 'local-host-composed-'));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();

  try {
    const checkout = join(root, 'runtime'), directory = join(root, 'source'), home = join(root, 'homes');

    await mkdir(home);

    for (const path of [checkout, directory]) {
      await mkdir(path); git(path, 'init', '-q'); await writeFile(join(path, 'value'), 'fixture');
      git(path, 'add', '.'); git(path, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
    }

    git(directory, 'remote', 'add', 'origin', 'https://github.com/owner/source.git');
    const sentinel = join(root, 'unexpected-hook');
    const malicious = join(root, 'malicious');

    await mkdir(malicious);
    await writeFile(join(malicious, 'post-checkout'), `#!/bin/sh\ntouch '${sentinel}'\n`, { mode: 0o700 });
    git(directory, 'config', 'core.hooksPath', malicious);
    git(directory, 'config', 'core.fsmonitor', `touch '${sentinel}'`);
    git(directory, 'config', 'init.templateDir', malicious);
    const pin = { repository: 'owner/runtime', commit: git(checkout, 'rev-parse', 'HEAD'), path: 'agent-workflows/development/workflow.yml' };
    const profile = localProfile.parse({ kind: 'local-host', hostId: randomUUID(), checkout, directory, home,
      sourceCommit: git(directory, 'rev-parse', 'HEAD'), model: 'fixture',
      source: { member: 'source', repository: 'owner/source', branch: 'fixture', effects: ['read', 'edit', 'check', 'publish'], check: ['true'] },
      network: { repository: 'owner/source', branch: 'fixture', tokenVariable: 'SOURCE_TOKEN' },
      service: { host: '127.0.0.1', port: 8765, tokenVariable: 'HOST_TOKEN' },
      execution: { version: 2, workspace: 'fixture', runtime: pin, definition: pin, resources: ['roles/fixture.md'], timeoutSeconds: 60, retentionReserveSeconds: 30,
        storage: { accountId: 'a'.repeat(32), endpoint: `https://${'a'.repeat(32)}.r2.cloudflarestorage.com`, bucket: 'fixture', authorityPrefix: 'authority/', evidencePrefix: 'evidence/', accessKey: 'ACCESS_KEY', secretKey: 'SECRET_KEY', ttlSeconds: 600 } } });
    let destroyed = 0;
    const rows = new Map<string, Versioned>(); let version = 0;
    const objects = new Map<string, Buffer>();
    let mode = 'complete'; let executions = 0;
    let nativeFailure: unknown;
    let hungId = ''; let now = Date.now();
    let retained!: () => void;
    let retainedFact = Promise.resolve();
    const dependencies = { now: () => now, budgets: { retentionMs: 30000, observationMs: 5000, shutdownMs: 50 }, records: { async read(id: string) {
      if (mode === 'unavailable-authority' && id === hungId) throw Error('Authority unavailable');

      if (mode === 'hung-authority' && id === hungId) return new Promise<never>(() => {});

      return rows.get(id) ?? null;
    },
      async replace(id: string, expected: string | null, value: Admission) {
        if ((rows.get(id)?.version ?? null) !== expected) return null;

        const next = { value: structuredClone(value), version: String(++version) };

          rows.set(id, next);

        if (value.hostLifecycle?.manifest || value.hostLifecycle?.stage === 'unresolved') retained();

        if (mode === 'lost-ack' && value.hostLifecycle?.manifest) throw Error('Committed observation ACK lost');

        return next;
      },
      async readCheckpoint() { return null; }, async writeCheckpoint() { throw Error('Unexpected checkpoint'); }, destroy() { destroyed++; } },
      evidence: { destroy() {}, send: (async (command: { input: { Key: string; Body?: Buffer } }) => {
        const key = command.input.Key;

        if (mode === 'hung-s3-send' || mode === 'hung-s3-read' && command instanceof GetObjectCommand) return new Promise<never>(() => {});

        if (mode === 'partial' && key.endsWith('session.jsonl')) throw Error('Injected upload loss');

        if (command instanceof GetObjectCommand) { const body = objects.get(key)!;

            return { ETag: '"fixture"', ContentLength: body.length, Body: Readable.from([body]) }; }

        assert(!objects.has(key)); objects.set(key, Buffer.from(command.input.Body!));

          return { ETag: '"fixture"' };
      }) as S3Client['send'] },
      run: (async (options: Parameters<NonNullable<import('../../workflow-runtime/src/local-host.ts').LocalHostDependencies['run']>>[0]) => {
        executions++;

        if (mode === 'hung-authority' || mode === 'unavailable-authority') { hungId = options.binding.execution;

          return rows.get(options.binding.execution)!.value.receipt; }

        if (mode === 'hung-native') return new Promise<never>(() => {});

        if (mode === 'real-crash' || mode === 'real-lost-ack' || mode === 'real-cancel-after-journal') {
          const cli = fileURLToPath(new URL('../../../toolchains/spec-kit/.venv/bin/specify', import.meta.url));
          const provenance = JSON.parse(await readFile(new URL('../../../toolchains/spec-kit/.venv/lib/python3.12/site-packages/specify_cli-1.4.3.dist-info/direct_url.json', import.meta.url), 'utf8'));

          assert.equal(provenance.vcs_info.commit_id, '980b3d027f4bd7958c35f97f618d854b41320e3f');
          const project = join(options.home, 'engine');

          await mkdir(join(project, '.specify/workflows'), { recursive: true });
          const graph = join(project, 'workflow.yml');
          const parentBefore = (await options.authority.records.read(options.binding.execution))!;
          const owner = randomUUID();

          try { if (!parentBefore.value.recovery) await options.authority.update(parentBefore, { phase: 'acknowledged', recovery: { owner, occurrence: 'probe', contextDigest: digest('context'), environmentDigest: digest('environment'),
            deadline: Date.now() + 30000, observedAt: Date.now(), fence: 1, continuations: 0, state: 'active' } }); } catch (error) { nativeFailure = error;

            throw error; }

          const abort = new AbortController();
          let inspected = false;
          const probe = createServer(async (_req, res) => {
            try {
              const parent = (await options.authority.records.read(options.binding.execution))!;
              const run = parent.value.nativeAttempts!.runs[0];
              const state = JSON.parse(await readFile(join(project, '.specify/workflows/runs', run, 'state.json'), 'utf8'));

              assert.equal(state.run_id, run); assert.equal(state.workflow_id, 'development'); assert.equal(state.inputs.execution, options.binding.execution);
              inspected = true; abort.abort(Error('Crash after real checkpoint before final stdout'));
            } finally { res.end(); }
          });

          await new Promise<void>(ok => probe.listen(0, '127.0.0.1', ok));
          const port = (probe.address() as {port:number}).port;
          const script = join(project, 'probe.mjs');

          await writeFile(script, `await fetch('http://127.0.0.1:${port}'); await new Promise(()=>{});`);
          await writeFile(graph, `schema_version: '1.0'\nworkflow: {id: development, name: Credential-free ordering probe, version: 0.1.0}\ninputs:\n  execution: {type: string, required: true}\nsteps:\n  - id: checkpoint_probe\n    type: shell\n    strict: true\n    timeout: 10\n    run: node ${script}\n`);
          const launch = () => launchNativeEngine({ authority: options.authority, execution: options.binding.execution, owner, fence: 1, project, cli, graph,
            env: { PATH: process.env.PATH, HOME: options.home }, inputs: { execution: options.binding.execution }, signal: abort.signal,
            async active() { assert.equal((await options.authority.records.read(options.binding.execution))?.value.actor, options.binding.actor); }, cancel() {} });
          const replace = dependencies.records.replace.bind(dependencies.records);
          let journalSeen = false;

          dependencies.records.replace = async (id, expected, value) => {
            if (id === options.binding.execution && value.nativeAttempts?.runs.length && !rows.get(id)?.value.nativeAttempts?.runs.length) {
              await assert.rejects(lstat(join(project, '.specify/workflows/runs')), { code: 'ENOENT' });
              const saved = await replace(id, expected, value);

              journalSeen = true;

              if (mode === 'real-lost-ack') throw Error('Early identity committed ACK lost');

              if (mode === 'real-cancel-after-journal') abort.abort(Error('Canceled after journal before spawn'));

              return saved;
            }

            return replace(id, expected, value);
          };

          try {
            if (mode !== 'real-crash') {
              await assert.rejects(launch(), /ACK lost|Canceled after journal/);
              assert(journalSeen); assert.equal(inspected, false);
              await assert.rejects(lstat(join(project, '.specify/workflows/runs')), { code: 'ENOENT' });
              await assert.rejects(launchNativeEngine({ authority: options.authority, execution: options.binding.execution, owner, fence: 1, project, cli, graph,
                env: {}, inputs: {}, signal: new AbortController().signal, async active() {}, cancel() {} }), /consumed/);

              throw Error('No engine effect after uncertain journal/cancellation');
            }

            const result = await launch();

            assert(journalSeen);
            assert(inspected, JSON.stringify(result)); assert.throws(() => JSON.parse(result.stdout));
            await assert.rejects(launch(), /Crash after/);
            const freshSignal = new AbortController().signal;

            await assert.rejects(launchNativeEngine({ authority: options.authority, execution: options.binding.execution, owner, fence: 1, project, cli, graph,
              env: {}, inputs: {}, signal: freshSignal, async active() {}, cancel() {} }), /Preexisting|consumed/);
          } catch (error) { nativeFailure = error;

            throw error; } finally { dependencies.records.replace = replace; await new Promise<void>(ok => probe.close(() => ok())); }

          throw Error('Actual native engine killed after checkpoint');
        }

        if (mode === 'failed') throw Error('Injected native failure');

        const { home: executionHome, authority, binding } = options;
        const origins = ['a'.repeat(64), 'b'.repeat(64)];
        const checkpoint = { run_id: mode === 'failed-after-foreign-run' ? 'deadbeef' : '1234abcd', inputs: { execution: mode === 'failed-after-foreign-execution' ? 'foreign' : binding.execution },
          status: mode.startsWith('failed-after') ? 'failed' : 'completed', workflow_id: mode === 'failed-after-foreign-workflow' ? 'foreign' : 'development' };
        const checkpointDir = join(executionHome, 'engine/.specify/workflows/runs/1234abcd');

        await mkdir(checkpointDir, { recursive: true });

        if (mode !== 'checkpoint') await writeFile(join(checkpointDir, 'state.json'), mode === 'failed-after-malformed' ? '{"run_id":' : JSON.stringify(checkpoint));

        await writeFile(join(executionHome, 'engine-output.json'), JSON.stringify({ code: 0, stdout: '{"run_id":"1234abcd"}', stderr: '' }));

        for (const origin of origins) {
          const nativeId = randomUUID(), body = Buffer.from(JSON.stringify({ type: 'session', id: nativeId }) + '\n'
            + (mode === 'large-transcripts' ? JSON.stringify({ type: 'message', text: 'retained-native-evidence '.repeat(550000) }) + '\n' : ''));
          const dir = join(executionHome, 'native', origin);

          await mkdir(dir, { recursive: true });

          if (mode !== 'session') await writeFile(join(dir, 'session.jsonl'), body);

          const parent = (await authority.records.read(binding.execution))!;

          rows.set(origin, { version: String(++version), value: { ...parent.value, receipt: { ...parent.value.receipt, resolved: { ...parent.value.receipt.resolved, intent: { ...parent.value.receipt.resolved.intent, input: { execution_ref: binding.execution } } } }, session: { parent: binding.execution, harness: 'fixture', nativeId,
            bytes: body.length, prefixDigest: createHash('sha256').update(body).digest('hex'), head: origin } } });
        }

        const current = (await authority.records.read(binding.execution))!;

        if (mode.startsWith('failed-after')) {
          await authority.update(current, { nativeAttempts: { origins, runs: mode === 'failed-after-session' ? [] : ['1234abcd'] } });

          throw Error('Injected failure after actual native evidence');
        }

        return (await authority.update(current, { receipt: { ...current.value.receipt, state: 'completed', result: { native: {
          runId: '1234abcd', checkpointDigest: digest(checkpoint), independentSessions: origins } } } })).value.receipt;
      }) };
    const env = { HOST_TOKEN: 'x'.repeat(32), SOURCE_TOKEN: 'fixture-only', ACCESS_KEY: 'fixture-access', SECRET_KEY: 'fixture-secret' };
    const host = await createLocalHost(profile, env, dependencies);
    const socket = await serveLocalHttp(host, 0);
    const client = new Client({ name: 'composition', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });

    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(socket.url), { requestInit: { headers: { authorization: `Bearer ${env.HOST_TOKEN}` } } }));
      assert((await client.listTools()).tools.some(tool => tool.name === 'workflow_run'));

      for (const scenario of ['complete', 'large-transcripts', 'session', 'checkpoint', 'partial', 'failed', 'failed-after-session', 'failed-after-checkpoint', 'failed-after-foreign-run', 'failed-after-foreign-execution', 'failed-after-foreign-workflow', 'failed-after-malformed', 'lost-ack', 'real-crash', 'real-lost-ack', 'real-cancel-after-journal']) {
        mode = scenario;
        retainedFact = new Promise<void>(ok => { retained = ok; });
        const response = await client.callTool({ name: 'workflow_run', arguments: { workspace: 'fixture', workflow: 'development', key: scenario,
          input: { task: 'fixture only; no native dispatch', repos: ['source'] } } });

        assert.equal(response.isError, undefined, JSON.stringify(response));
        const id = (response.structuredContent as { id: string }).id;

        await retainedFact;
        const fact = rows.get(id)!.value.hostLifecycle!;

        assert(fact.manifest, JSON.stringify(fact));
        const manifest = JSON.parse(objects.get(fact.manifestLocator!)!.toString());

        assert.equal(manifest.complete, ['complete', 'large-transcripts', 'lost-ack'].includes(scenario));
        assert.equal(fact.retention === 'retained', ['complete', 'large-transcripts', 'lost-ack'].includes(scenario));

        if (scenario === 'large-transcripts') {
          assert(fact.bytes > 24000000);
          assert.equal(fact.bytes, manifest.objects.reduce((total: number, entry: { bytes: number }) => total + entry.bytes, 0));

          for (const entry of manifest.objects) {
            const uploaded = objects.get(`evidence/${id}/${entry.path}`)!;

            assert.equal(uploaded.length, entry.bytes);
            assert.equal(createHash('sha256').update(uploaded).digest('hex'), entry.sha256);
            assert.deepEqual(uploaded, await readFile(join(home, id, entry.path)));
          }
        }

        if (scenario === 'complete') assert.equal(manifest.objects.length, 4);

        if (scenario === 'real-crash') {
          const run = rows.get(id)!.value.nativeAttempts?.runs[0];

          assert(run, JSON.stringify(manifest) + String(nativeFailure));
          const path = `engine/.specify/workflows/runs/${run}/state.json`;

          assert.equal(manifest.validation[path]?.status, 'identity-verified-unsettled', JSON.stringify({ manifest, output: objects.get(`evidence/${id}/engine-output.json`)?.toString() }));
          assert.equal(manifest.validation[path].sha256, createHash('sha256').update(objects.get(`evidence/${id}/${path}`)!).digest('hex'));
          assert(manifest.objects.some((entry: {path:string}) => entry.path === path));
        }

        if (scenario.startsWith('failed-after')) {
          assert(manifest.objects.some((entry: {path:string}) => entry.path === `native/${'a'.repeat(64)}/session.jsonl`));

          if (scenario !== 'failed-after-session') {
            const path = 'engine/.specify/workflows/runs/1234abcd/state.json';

            assert(manifest.objects.some((entry: {path:string}) => entry.path === path));
            assert.equal(manifest.validation[path].status, scenario === 'failed-after-checkpoint' ? 'identity-verified-unsettled'
              : scenario === 'failed-after-malformed' ? 'unverified-malformed' : 'identity-mismatch');
          }
        }

        assert.equal(createHash('sha256').update(objects.get(fact.manifestLocator!)!).digest('hex'), fact.manifest);
      }
    } finally { await client.close(); await socket.close(100); await host.close(); }

    await assert.rejects(lstat(sentinel), { code: 'ENOENT' });
    const report = await host.close();

    assert.equal(report.unresolved.length, 14); assert.equal(executions, 16); assert.deepEqual(report.undrained, []); assert.equal(report.transport.drained, true); assert.equal(destroyed, 1);
    await assert.rejects(createLocalHost({ ...profile, sourceCommit: 'b'.repeat(40) }, env, dependencies), /unpinned/);
    await assert.rejects(createLocalHost({ ...profile, home: directory }, env, dependencies), /overlap/);

    for (const fault of ['hung-authority', 'hung-native', 'unavailable-authority', 'hung-s3-send', 'hung-s3-read']) {
      mode = fault; hungId = '';
      dependencies.budgets.retentionMs = 100; dependencies.budgets.observationMs = 50;
      const failing = await createLocalHost(profile, env, dependencies);
      const bridge = await serveLocalHttp(failing, 0);
      const observer = new Client({ name: fault, version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });

      await observer.connect(new StreamableHTTPClientTransport(new URL(bridge.url), { requestInit: { headers: { authorization: `Bearer ${env.HOST_TOKEN}` } } }));
      let started!: () => void;
      const previousRun = dependencies.run;
      const effectStarted = new Promise<void>(resolve => started = resolve);

      // Host captures dependency object, not a tool-controlled backend selector.
      dependencies.run = async options => { started();

        return previousRun(options); };

      const receipt = await observer.callTool({ name: 'workflow_run', arguments: { workspace: 'fixture', workflow: 'development', key: fault, input: { task: 'fault fixture', repos: ['source'] } } });
      const execution = (receipt.structuredContent as {id:string}).id;

      await effectStarted;
      const faultReport = await failing.close();

      assert(faultReport.unresolved.includes(execution));

      if (fault === 'hung-native' || fault === 'hung-authority') assert(faultReport.undrained.includes(execution), JSON.stringify(faultReport));

      assert.equal(rows.get(execution)?.value.receipt.state === 'completed', fault.startsWith('hung-s3'));
      assert.equal(faultReport.restartReconciliation, 'not-performed');
      await observer.close(); await bridge.close(100);
      dependencies.run = previousRun;
    }

    mode = 'complete';
    dependencies.budgets.retentionMs = 30000; dependencies.budgets.observationMs = 5000;
    const detached = await createLocalHost(profile, env, dependencies);
    const detachedSocket = await serveLocalHttp(detached, 0);
    const detachedClient = new Client({ name: 'disconnect', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });

    await detachedClient.connect(new StreamableHTTPClientTransport(new URL(detachedSocket.url), { requestInit: { headers: { authorization: `Bearer ${env.HOST_TOKEN}` } } }));
    const actualRun = dependencies.run;
    let releaseBusiness!: () => void, enteredBusiness!: () => void;
    const businessHeld = new Promise<void>(resolve => releaseBusiness = resolve);
    const businessEntered = new Promise<void>(resolve => enteredBusiness = resolve);

    dependencies.run = async options => { enteredBusiness(); await businessHeld; assert.equal(options.signal.aborted, false, 'observer disconnect is not native cancellation');

      return actualRun(options); };

    retainedFact = new Promise<void>(ok => retained = ok);
    const detachedReceipt = await detachedClient.callTool({ name: 'workflow_run', arguments: { workspace: 'fixture', workflow: 'development', key: 'disconnect', input: { task: 'disconnect', repos: ['source'] } } });

    await businessEntered; await detachedClient.close();
    releaseBusiness(); await retainedFact;
    assert.equal(rows.get((detachedReceipt.structuredContent as {id:string}).id)?.value.hostLifecycle?.retention, 'retained');
    await detached.close(); await detachedSocket.close(100); dependencies.run = actualRun;
    // Real preclaim bootstrap failure: reserve creates home before clone. An
    // occupied home fails mkdir, without entering native runner or replaying.
    const bootstrap = await createLocalHost(profile, env, dependencies);
    const bootstrapSocket = await serveLocalHttp(bootstrap, 0);
    const bootstrapClient = new Client({ name: 'bootstrap', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });

    await bootstrapClient.connect(new StreamableHTTPClientTransport(new URL(bootstrapSocket.url), { requestInit: { headers: { authorization: `Bearer ${env.HOST_TOKEN}` } } }));
    const previousReplace = dependencies.records.replace.bind(dependencies.records);

    dependencies.records.replace = async (id, expected, value) => {
      if (expected === null && value.receipt.resolved.intent.key === 'bootstrap') await mkdir(join(home, id));

      return previousReplace(id, expected, value);
    };

    retainedFact = new Promise<void>(ok => retained = ok);
    const beforeBootstrap = executions;
    const bootstrapReceipt = await bootstrapClient.callTool({ name: 'workflow_run', arguments: { workspace: 'fixture', workflow: 'development', key: 'bootstrap', input: { task: 'bootstrap', repos: ['source'] } } });
    const bootstrapId = (bootstrapReceipt.structuredContent as {id:string}).id;

    await retainedFact;
    assert.equal(executions, beforeBootstrap);
    assert.equal(rows.get(bootstrapId)?.value.hostLifecycle?.execution, 'not-started');
    assert((await bootstrap.close()).unresolved.includes(bootstrapId));
    await bootstrapClient.close(); await bootstrapSocket.close(100);
    dependencies.records.replace = previousReplace;
    const late = await createLocalHost(profile, env, dependencies);
    const lateSocket = await serveLocalHttp(late, 0);
    const lateClient = new Client({ name: 'late', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });

    await lateClient.connect(new StreamableHTTPClientTransport(new URL(lateSocket.url), { requestInit: { headers: { authorization: `Bearer ${env.HOST_TOKEN}` } } }));
    now += 1000000;
    const countBefore = rows.size;
    const rejected = await lateClient.callTool({ name: 'workflow_run', arguments: { workspace: 'fixture', workflow: 'development', key: 'late', input: { task: 'late', repos: ['source'] } } });

    assert.equal(rejected.isError, true); assert.equal(rows.size, countBefore);
    await lateClient.close(); await lateSocket.close(100); await late.close();
    now = Date.now();

    for (const [key, value] of [['include.path', '/tmp/not-authorized'], ['filter.bad.clean', 'touch /tmp/never-execute']]) {
      git(directory, 'config', key, value);
      await assert.rejects(createLocalHost(profile, env, dependencies), /config indirection/);
      git(directory, 'config', '--unset', key);
    }

    await writeFile(join(directory, '.git/objects/info/alternates'), '/tmp/never-read');
    await assert.rejects(createLocalHost(profile, env, dependencies), /External objects/);
    await rm(join(directory, '.git/objects/info/alternates'));
    const restarted = await createLocalHost(profile, env, dependencies);
    const restartedReport = await restarted.close();

    assert.equal(restartedReport.restartReconciliation, 'not-performed');
    assert.equal(executions, 22, 'restart must not adopt/replay durable attempts');
    assert([...rows.values()].some(row => row.value.hostLifecycle?.retention === 'partial'));
  } finally { await rm(root, { recursive: true, force: true }); }
});
