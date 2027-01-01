import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { agentTurnProcess } from '../src/agent-turn-process.ts';
import { piAgentTurnHost } from '../src/agent-invocation.ts';
import { NativeFailure } from '../src/native-failure.ts';
import { serveTools } from '../src/tools.ts';
import { retainRemoteEvidence } from '../src/remote-retention.ts';
import type { RemoteS3Records } from '../src/remote-records.ts';
import type { RemoteRunnerClaim } from '../src/remote-receiver.ts';

const origin = 'a'.repeat(64), secret = 'synthetic-private-credential';

test('actual child failures retain partial output, status/signal, abort/deadline and output bounds privately', async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-diagnostics-'));
  const previousEnvironment = { ...process.env };

  // The injected process never calls inference; fixture configuration must not
  // depend on credentials inherited from a paid-agent launcher.
  Object.assign(process.env, { INFERENCE_BASE_URL: 'http://127.0.0.1:1/v1', INFERENCE_API_KEY: 'synthetic' });

  try {
    for (const mode of ['exit', 'signal', 'abort', 'deadline', 'capture', 'host']) {
      const dir = join(root, mode);

      await mkdir(dir);
      const controller = new AbortController();
      const host = piAgentTurnHost({ root: dir, outputBytes: mode === 'bound' ? 80 : 10000,
        async resource() { throw Error('unused'); }, async tools() { if (mode === 'host') throw Error(secret);

          return { async call() { return null; } }; },
        async process(_args, options) {
          await writeFile(join(options.cwd, 'session.jsonl'), mode === 'capture' ? 'broken' : JSON.stringify({ type: 'session', id: 'partial' }) + '\n');

          if (mode === 'capture') return { stdout: '', stderr: '' };

          const program = `process.stdout.write('partial-out');process.stderr.write('${secret}');` +
            (mode === 'exit' ? 'process.exitCode=17' : mode === 'signal' ? "process.kill(process.pid,'SIGTERM')" : mode === 'bound' ? "process.stdout.write('x'.repeat(1000))" : 'setInterval(()=>{},1000)');

          if (mode === 'abort') setTimeout(() => controller.abort(Error(secret)), 150);

          return agentTurnProcess(['-e', program], options);
        } });
      const expected = { exit: 'process-exit', signal: 'process-signal', bound: 'output-bound', abort: 'canceled', deadline: 'deadline', capture: 'capture', host: 'host' }[mode];

      await assert.rejects(host.run({ origin, submission: { binding: { invocation: origin, session: origin, occurrence: 'failure', contextDigest: 'a'.repeat(64), schemaDigest: 'b'.repeat(64) }, async read() { return undefined; }, async write() { throw Error('unused'); } }, model: 'fixture', prompt: { text: 'test' }, policy: {}, deadline: Date.now() + (mode === 'deadline' ? 300 : 10000), signal: controller.signal, async authorize() {} } as any), error => {
        assert(error instanceof NativeFailure); assert.equal(error.kind, expected); assert.doesNotMatch(error.message, new RegExp(secret)); assert.equal(error.evidenceRef, `native/${origin}/failure.json`);

        return true;
      });
      const artifact = JSON.parse(await readFile(join(dir, origin, 'failure.json'), 'utf8'));

      assert.equal(artifact.status, 'failed'); assert.equal(artifact.origin, origin);

      if (mode === 'exit' || mode === 'signal') {
        assert.equal(artifact.primary.facts.code, mode === 'exit' ? 17 : null);
        assert.equal(artifact.primary.facts.signal, mode === 'signal' ? 'SIGTERM' : null);
        assert.equal(artifact.primary.facts.stderr, secret); assert.equal(artifact.primary.facts.stdout, 'partial-out');
      }

      if (mode === 'host') assert.match(JSON.stringify(artifact), new RegExp(secret));
    }

    // Existing private retention uploads/readbacks the exact failure bytes.
    const objects = new Map<string, string>();
    const store = { namespace: async () => 'private/', put: async (key: string, text: string) => { objects.set(key, text);

        return 'v'; }, get: async (key: string) => objects.has(key) ? { text: objects.get(key), version: 'v' } : null } as unknown as RemoteS3Records;
    const retained = await retainRemoteEvidence(store, 'b'.repeat(64), { owner: 'test', fence: 1, specDigest: 'c'.repeat(64) } as RemoteRunnerClaim, root);
    const index = JSON.parse(objects.get(retained.key)!);
    const file = index.files.find((f: any) => f.path === `exit/${origin}/failure.json`);
    const bytes = Buffer.concat(file.chunks.map((key: string) => Buffer.from(JSON.parse(objects.get(key)!).base64, 'base64')));

    assert.deepEqual(bytes, await readFile(join(root, 'exit', origin, 'failure.json')));
  } finally { process.env = previousEnvironment; await rm(root, { recursive: true, force: true }); }
});
test('actual native bridge failure exposes only fixed classification/reference, never private body', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bridge-diagnostics-'));
  const server = await serveTools(join(root, 'bridge.sock'), { async call() { throw new NativeFailure('process-exit', `native/${origin}/failure.json`, { stderr: secret }); } }, { names: ['agent_invoke'] });

  try {
    const script = new URL('../resources/spec-kit/agent-invocation/scripts/invoke.ts', import.meta.url).pathname;

    await assert.rejects(promisify(execFile)(process.execPath, ['--experimental-strip-types', script], { env: { WORKFLOW_TOOL_SOCKET: server.socket, WORKFLOW_TOOL_TOKEN: server.token } }), error => {
      const e = error as Error & { stderr: string; stdout: string };

      assert.match(e.stderr, /process-exit/); assert.match(e.stderr, new RegExp(`native/${origin}/failure.json`));
      assert.doesNotMatch(e.stderr + e.stdout + e.message, new RegExp(secret));

      return true;
    });
    await assert.rejects(promisify(execFile)(process.execPath, ['--experimental-strip-types', script], { env: { WORKFLOW_TOOL_SOCKET: join(root, secret), WORKFLOW_TOOL_TOKEN: 'unused' } }), error => {
      const e = error as Error & { stderr: string; stdout: string };

      assert.match(e.stderr, /failed \(transport\)/); assert.doesNotMatch(e.stderr + e.stdout, new RegExp(secret));

      return true;
    });
  } finally { await server.quiesce(); await server.close(); await rm(root, { recursive: true, force: true }); }
});
