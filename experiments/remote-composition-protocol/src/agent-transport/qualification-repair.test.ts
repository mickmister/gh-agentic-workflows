import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createToolBridgeCore, defineSandbox, hostForSandbox } from '@tanstack/ai-sandbox';
import { dockerSandbox } from '@tanstack/ai-sandbox-docker';
import { DockerHandle, type DockerHandleDeps } from '@tanstack/ai-sandbox-docker';
import { startOpencodeServerInSandbox } from '@tanstack/ai-opencode';
import { QualificationBoundary, qualificationRole } from './qualification.js';
import { attemptCleanup, createAttempt, persistExclusive, snapshot } from './qualification-evidence.js';

// Inspect the advertised MCP surface, not the host-side Zod source representation.
test('unpredictable expected marker is file-only, absent from advertised tool schema and instructions', async () => {
  const marker = randomBytes(32).toString('hex');
  const boundary = new QualificationBoundary('author', marker);
  const role = qualificationRole(boundary, []);
  const core = createToolBridgeCore([...(role.tools ?? [])], {
    threadId: 'thread', context: { run: { runId: 'op' } },
  });
  const advertised = JSON.stringify({ tools: core.listTools(), instructions: role.systemPrompts });

  assert.ok(!advertised.includes(marker));
  const schema = core.listTools()[0].inputSchema as unknown as { properties: { marker: { type: string; enum?: unknown } } };

  assert.equal(schema.properties.marker.type, 'string');
  assert.equal(schema.properties.marker.enum, undefined);
  boundary.begin('op', 'main');
  boundary.observe('op', 'session');
  assert.equal((await core.callTool('submit_author', { phase: 'main', marker: 'ALPHA' })).isError, true);
  assert.notEqual((await core.callTool('submit_author', { phase: 'main', marker })).isError, true);
});

test('exclusive private main snapshot survives subsequent interview mutation and write attempts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qualification-evidence-'));

  try {
    await assert.rejects(createAttempt('relative'), /absolute/);
    await chmod(root, 0o755);
    await assert.rejects(createAttempt(root), /private/);
    await chmod(root, 0o700);
    const output = await createAttempt(root);
    const other = await createAttempt(root);

    assert.notEqual(output, other);
    assert.equal((await stat(output)).mode & 0o777, 0o700);
    const boundary = new QualificationBoundary('author', 'file-only-marker');

    boundary.begin('main-op', 'main');
    boundary.observe('main-op', 'original');
    boundary.accept('main-op', 'author', 'submit_author', { phase: 'main', marker: 'file-only-marker' });
    boundary.finish('main-op', true);
    await persistExclusive(output, 'author-main.json', snapshot([boundary]));
    const main = snapshot([boundary]);

    await persistExclusive(output, 'main.json', { sessions: main });
    boundary.begin('interview-op', 'interview');
    boundary.observe('interview-op', 'original');
    boundary.accept('interview-op', 'author', 'submit_author', { phase: 'interview', marker: 'file-only-marker' });
    boundary.finish('interview-op', true);
    await persistExclusive(output, 'author-interview.json', snapshot([boundary]));
    const stored = JSON.parse(await readFile(join(output, 'main.json'), 'utf8'));

    assert.equal(stored.sessions[0].sessionId, 'original');
    assert.deepEqual(stored.sessions[0].receipts.map((receipt: { operationId: string }) => receipt.operationId), ['main-op']);
    assert.ok(stored.sessions[0].events.every((event: { operationId: string }) => event.operationId === 'main-op'));
    assert.equal(main[0].receipts.length, 1);
    await assert.rejects(persistExclusive(output, 'main.json', {}), { code: 'EEXIST' });
    assert.equal((await stat(join(output, 'main.json'))).mode & 0o777, 0o600);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('failed evidence, host closure and first destroy cannot skip second destroy; diagnostics sanitized', async () => {
  const attempted: string[] = [];
  const failures = await attemptCleanup(['final-evidence', 'host-close', 'destroy-author', 'destroy-auditor'].map(name => ({
    name, run: async () => {
      attempted.push(name);

      if (name !== 'destroy-auditor') throw Error('fake-sensitive-provider-payload');
    },
  })));

  assert.deepEqual(attempted, ['final-evidence', 'host-close', 'destroy-author', 'destroy-auditor']);
  assert.deepEqual(failures, ['final-evidence', 'host-close', 'destroy-author']);
  assert.ok(!JSON.stringify(failures).includes('fake-sensitive'));
});

test('cleanup uses the original thread key regardless of operation; Docker routes bridge via host gateway', () => {
  const sandbox = defineSandbox({ id: 'owned', provider: dockerSandbox({ image: 'unused-offline' }),
    lifecycle: { reuse: 'thread', snapshot: 'none' } });

  assert.equal(sandbox.key({ threadId: 'original', runId: 'main' }), sandbox.key({ threadId: 'original', runId: 'cleanup' }));
  assert.notEqual(sandbox.key({ threadId: 'original', runId: 'main' }), sandbox.key({ threadId: 'other', runId: 'cleanup' }));
  assert.equal(hostForSandbox('docker'), 'host.docker.internal');
});

test('installed OpenCode server and Docker handle put auth in Docker Env metadata, never executable Cmd', async () => {
  const calls: { Cmd: string[]; Env: string[]; WorkingDir: string }[] = [];
  // Stop at the Docker API boundary: no daemon, shell, model or credential access.
  const container = {
    id: 'owned-fixture',
    exec: async (options: typeof calls[number]) => {
      calls.push(options);

      throw Error('fixture-stop-before-execution');
    },
  };
  const handle = new DockerHandle({ container, docker: {}, workdir: '/workspace', removeOnDestroy: true,
    forkFactory: async () => { throw Error('not used'); },
  } as unknown as DockerHandleDeps);
  const fakeKey = 'fabricated-inference-secret';
  const fakeBridgeToken = 'fabricated-mcp-token';

  await handle.env.set({ HOME: '/qualification-home', INFERENCE_API_KEY: fakeKey });
  await assert.rejects(startOpencodeServerInSandbox(handle, { cwd: '/workspace', port: 4096,
    env: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ mcp: { tanstack: {
      type: 'remote', url: 'http://host.docker.internal:12345/mcp', headers: { Authorization: `Bearer ${fakeBridgeToken}` },
    } } }) },
  }), /fixture-stop/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].WorkingDir, '/workspace');
  assert.ok(calls[0].Cmd.join(' ').includes('opencode serve'));

  for (const secret of [fakeKey, fakeBridgeToken]) {
    assert.ok(!JSON.stringify(calls[0].Cmd).includes(secret));
    assert.ok(JSON.stringify(calls[0].Env).includes(secret));
  }

  assert.ok(calls[0].Env.includes('HOME=/qualification-home'));
});
