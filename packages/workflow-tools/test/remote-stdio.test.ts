import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

test('clean packed candidate genuine stdio SDK handshake/list/status, controlled effects only, no HTTP server', { timeout: 120000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-stdio-packed-'));
  try {
    // This invokes the actual package lifecycle and unpacks only shipped files.
    execFileSync('pnpm', ['pack', '--pack-destination', root], { cwd: new URL('..', import.meta.url), stdio: 'pipe' });
    execFileSync('tar', ['xf', join(root, 'mickmister-workflow-tools-0.0.0.tgz'), '-C', root]);
    const entry = join(root, 'entry.mjs');
    await writeFile(entry, `import { connectRemoteStdio } from './package/dist/remote-stdio.mjs';
await connectRemoteStdio(async (callId, signal) => ({ callId, signal, actor:'github:123', async authorize(){}, services:{
  async workflow_status(){ return {id:'controlled',workspace:'one',state:'queued',resolved:{intent:{workspace:'one',key:'fixture',workflow:'development',input:{}},runtime:{repository:'fixture/runtime',commit:'${'a'.repeat(40)}',path:'package.json'},definition:{repository:'fixture/deployment',commit:'${'b'.repeat(40)}',path:'graph.yml'},sources:[],policies:{standaloneResult:'receipt',onboardingStorage:'configured-store',workflowPublication:'explicit'}}}; }
} }));`);
    const client = new Client({ name: 'packed-stdio-witness', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
    const transport = new StdioClientTransport({ command: process.execPath, args: [entry], cwd: root,
      env: { PATH: process.env.PATH ?? '', HOME: root }, stderr: 'pipe' });
    let stderr = ''; transport.stderr?.on('data', chunk => { stderr += String(chunk); });
    try {
      await client.connect(transport);
      assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(), ['workflow_list', 'workflow_describe', 'workflow_validate', 'workflow_run', 'workflow_status', 'workflow_evidence'].sort());
      const value = await client.callTool({ name: 'workflow_status', arguments: { id: 'controlled' } });
      assert.equal(value.isError, undefined, JSON.stringify(value));
      assert.equal((value.structuredContent as { state: string }).state, 'queued');
      assert.equal(stderr, '');
    } finally { await client.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});
