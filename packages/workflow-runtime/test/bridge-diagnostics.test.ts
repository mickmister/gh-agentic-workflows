import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { retainRemoteEvidence } from '../src/remote-retention.ts';
import type { RemoteS3Records } from '../src/remote-records.ts';
import type { RemoteRunnerClaim } from '../src/remote-receiver.ts';
const secret = 'synthetic-bridge-private-secret';
test('actual bridge child retains unavailable/malformed/HTTP/bound/disconnected causes and production outer readback', async () => {
  const home = await mkdtemp(join(tmpdir(), 'bridge-private-')), directory = join(home, 'bridge-diagnostics'), socket = join(home, 'bridge.sock');
  await mkdir(directory, { mode: 0o700 });
  let mode = 'malformed';
  const server = createServer(async (req, res) => {
    for await (const _part of req) {}
    if (mode === 'disconnect') { res.writeHead(200); res.write(secret); setTimeout(() => res.destroy(), 10); return; }
    res.writeHead(mode === 'http' ? 503 : 200);
    res.end(mode === 'malformed' ? secret : mode === 'bound' ? secret + 'x'.repeat(260000) : JSON.stringify({ error: secret }));
  });
  const script = new URL('../resources/spec-kit/agent-invocation/scripts/invoke.ts', import.meta.url).pathname;
  async function run(target = socket, diagnostics = directory) {
    await assert.rejects(promisify(execFile)(process.execPath, ['--experimental-strip-types', script], { env: {
      WORKFLOW_TOOL_SOCKET: target, WORKFLOW_TOOL_TOKEN: 'fake', WORKFLOW_BRIDGE_DIAGNOSTICS: diagnostics,
    } }), error => {
      const e = error as Error & { stdout: string; stderr: string };
      assert.match(e.stderr, /failed \(transport\)/); assert.match(e.stderr, /private evidence: bridge-diagnostics\/failure-[0-9]+\.json/); assert.doesNotMatch(e.stderr + e.stdout + e.message, new RegExp(secret)); return true;
    });
  }
  try {
    await run(join(home, secret));
    await new Promise<void>(ok => server.listen(socket, ok));
    for (mode of ['malformed', 'http', 'bound', 'disconnect']) await run();
    const files = (await readdir(directory)).sort(); assert.equal(files.length, 5);
    const artifacts = await Promise.all(files.map(async file => {
      assert((await stat(join(directory, file))).size < 32000);
      assert.equal((await stat(join(directory, file))).mode & 0o777, 0o600);
      return JSON.parse(await readFile(join(directory, file), 'utf8'));
    }));
    assert.equal(artifacts[0].code, 'ENOENT'); assert.match(artifacts[0].message, new RegExp(secret));
    assert.equal(artifacts[2].httpStatus, 503);
    for (const artifact of artifacts.slice(1)) assert.match(Buffer.from(artifact.response, 'base64').toString(), new RegExp(secret));
    assert.match(artifacts[3].message, /bound/); assert.match(artifacts[4].message, /disconnect|aborted/i);
    // Exhausted slots/writing failure never advertise unretained refs.
    await assert.rejects(promisify(execFile)(process.execPath, ['--experimental-strip-types', script], { env: { WORKFLOW_TOOL_SOCKET: join(home, secret), WORKFLOW_TOOL_TOKEN: 'fake', WORKFLOW_BRIDGE_DIAGNOSTICS: join(home, 'absent') } }), error => {
      assert.doesNotMatch((error as any).stderr, /private evidence:|synthetic-bridge/); return true;
    });
    const objects = new Map<string, string>();
    const store = { namespace: async () => 'private/', put: async (key: string, text: string) => { objects.set(key, text); return 'v'; }, get: async (key: string) => objects.has(key) ? { text: objects.get(key), version: 'v' } : null } as unknown as RemoteS3Records;
    const retained = await retainRemoteEvidence(store, 'b'.repeat(64), { owner: 'test', fence: 1, specDigest: 'c'.repeat(64) } as RemoteRunnerClaim, home);
    const index = JSON.parse(objects.get(retained.key)!); assert.equal(index.files.length, 5);
    for (const file of index.files) {
      const bytes = Buffer.concat(file.chunks.map((key: string) => Buffer.from(JSON.parse(objects.get(key)!).base64, 'base64')));
      assert.deepEqual(bytes, await readFile(join(home, file.path)));
    }
  } finally { server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok())); await rm(home, { recursive: true, force: true }); }
});
