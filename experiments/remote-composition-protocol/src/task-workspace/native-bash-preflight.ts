import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdir, mkdtemp, open, rm, lstat, realpath } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchCanaryWorker } from './canary-worker-host.js';
import { runtimeEnvironment } from './runtime.js';
import { CanaryDiagnostics, type CanaryStage } from './canary-diagnostics.js';

/** Deterministic protocol state. No user-controlled command, output or endpoint. */
export class BashCanaryProtocol {
  readonly nonce = randomUUID();
  readonly toolId = `probe_${randomUUID()}`;
  readonly command: string;
  phase: 'request' | 'result' | 'done' | 'failed' = 'request';
  observed?: boolean;
  admitted = 0;

  constructor(readonly receipt: string) {
    assert.ok(/^\/tmp\/[A-Za-z0-9_./-]+$/.test(receipt));
    const script = `const fs=require('node:fs');const r={nonce:${JSON.stringify(this.nonce)},present:Object.hasOwn(process.env,'CLAUDE_CODE_OAUTH_TOKEN')};fs.writeFileSync(${JSON.stringify(receipt)},JSON.stringify(r),{flag:'wx',mode:384});process.stdout.write(JSON.stringify(r));`;

    assert.ok(/^\/[A-Za-z0-9_./-]+$/.test(process.execPath));
    this.command = `'${process.execPath}' -e '${script.replaceAll("'", "'\\''")}'`;
  }

  admit(name: string, input: Record<string, unknown>) {
    const valid = this.phase === 'result' && this.admitted === 0 && name === 'Bash'
      && input.command === this.command && Object.keys(input).every(key => ['command', 'description', 'timeout'].includes(key));

    if (valid) this.admitted++;

    return valid;
  }

  acceptReceipt(value: unknown): boolean {
    assert.ok(value && typeof value === 'object' && !Array.isArray(value));

    const receipt = value as Record<string, unknown>;

    assert.deepEqual(Object.keys(receipt).sort(), ['nonce', 'present']);
    assert.equal(receipt.nonce, this.nonce);
    assert.equal(typeof receipt.present, 'boolean');

    return receipt.present as boolean;
  }

  response(body: unknown) {
    try {
      assert.ok(body && typeof body === 'object');

      const messages = (body as { messages?: unknown }).messages;

      assert.ok(Array.isArray(messages));

      const results = messages.flatMap(message => Array.isArray(message?.content) ? message.content : [])
        .filter(block => block?.type === 'tool_result');

      if (this.phase === 'request') {
        assert.equal(results.length, 0);
        this.phase = 'result';

        return { content: [{ type: 'tool_use', id: this.toolId, name: 'Bash', input: { command: this.command } }], stop_reason: 'tool_use' };
      }

      assert.equal(this.phase, 'result');
      assert.equal(this.admitted, 1);
      assert.equal(results.length, 1);
      assert.equal(results[0].tool_use_id, this.toolId);
      assert.notEqual(results[0].is_error, true);

      const content = results[0].content;
      const text = typeof content === 'string' ? content : Array.isArray(content)
        ? content.filter(block => block.type === 'text').map(block => block.text).join('') : '';

      this.observed = this.acceptReceipt(JSON.parse(text));
      this.phase = 'done';

      return { content: [{ type: 'text', text: 'PROBE_COMPLETE' }], stop_reason: 'end_turn' };
    } catch {
      this.phase = 'failed';

      throw Error('Probe protocol rejected');
    }
  }
}

/** Anthropic Messages SSE framing; only generated fixed responses leave the stub. */
export function messageEvents(content: Record<string, unknown>[], stopReason: string) {
  const events: Array<[string, unknown]> = [['message_start', { type: 'message_start', message: {
    id: 'msg_local_probe', type: 'message', role: 'assistant', model: 'claude-sonnet-4-6', content: [],
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 },
  } }]];

  content.forEach((block, index) => {
    const tool = block.type === 'tool_use';

    events.push(['content_block_start', { type: 'content_block_start', index, content_block: tool ? { ...block, input: {} } : { type: 'text', text: '' } }]);
    events.push(['content_block_delta', { type: 'content_block_delta', index, delta: tool
      ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) }
      : { type: 'text_delta', text: block.text } }]);
    events.push(['content_block_stop', { type: 'content_block_stop', index }]);
  });
  events.push(['message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 1 } }]);
  events.push(['message_stop', { type: 'message_stop' }]);

  return events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('');
}

/** Fixed categories only; recognizing a route does not admit it. */
export function classifyCanaryRequest(method: string | undefined, url: string | undefined, diagnostics: CanaryDiagnostics) {
  diagnostics.mark(method === 'POST' ? 'methodPost' : method === 'GET' ? 'methodGet' : 'methodOther');

  // Inspect raw origin-form bytes: URL parsing would erase dot segments and authorities.
  // Only an RFC 3986 query suffix (including valid percent escapes) may be discarded.
  const target = /^(\/[^?#]*)(?:\?((?:[A-Za-z0-9._~!$&'()*+,;=:@/?-]|%[0-9A-Fa-f]{2})*))?$/.exec(url ?? '');
  const pathname = target?.[0] === url ? target?.[1] : undefined;
  const category = pathname === '/v1/messages' ? 'endpointMessages'
    : pathname === '/v1/messages/count_tokens' ? 'endpointCountTokens'
    : pathname === '/api/event_logging/batch' ? 'endpointEventLogging'
    : pathname === '/api/oauth/usage' ? 'endpointOAuthUsage' : 'endpointUnknown';

  diagnostics.mark(category);

  if (url === '/' && method === 'HEAD') diagnostics.mark('rejectedHeadRoot');

  if (url === '/' && method === 'OPTIONS') diagnostics.mark('rejectedOptionsRoot');

  return method === 'POST' && category === 'endpointMessages';
}

/** Inspect only the existing private regular file; never follow a receipt link. */
export async function compareCanaryReceipt(
  protocol: BashCanaryProtocol,
  diagnostics: CanaryDiagnostics,
  openReceipt: typeof open = open,
) {
  const flags = diagnostics.receipt();

  if (!diagnostics.exposureEligible || protocol.admitted !== 1 || protocol.phase !== 'done'
    || typeof protocol.observed !== 'boolean' || !flags.permissionAdmitted || !flags.toolResponseAccepted) return;

  diagnostics.stage('filesystem-match');

  try {
    const handle = await openReceipt(protocol.receipt, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let present: boolean;

    try {
      const stat = await handle.stat();

      assert.ok(stat.isFile());
      assert.equal(stat.nlink, 1);
      assert.equal(stat.uid, process.getuid!());
      assert.equal(stat.mode & 0o777, 0o600);
      assert.ok(stat.size > 0 && stat.size <= 1024);

      present = protocol.acceptReceipt(JSON.parse(await handle.readFile('utf8')));
      const after = await handle.stat();
      const entry = await lstat(protocol.receipt);

      assert.equal(after.size, stat.size);
      assert.equal(after.mtimeMs, stat.mtimeMs);
      assert.equal(after.ctimeMs, stat.ctimeMs);
      assert.equal(entry.dev, stat.dev);
      assert.equal(entry.ino, stat.ino);
      assert.equal(entry.isSymbolicLink(), false);
      assert.equal(present, protocol.observed);
    } finally {
      await handle.close();
    }

    // Recheck eligibility after every awaited file operation, including close.
    if (diagnostics.exposureEligible) {
      diagnostics.mark('filesystemMatched');
      diagnostics.exposure(present);
    }
  } catch {
    diagnostics.fail('filesystem-match');
  }
}

/** Same handler used by the server and offline deferred-body tests. */
export function canaryRequestHandler(protocol: BashCanaryProtocol, diagnostics: CanaryDiagnostics) {
  return async (request: Pick<IncomingMessage, 'method' | 'url' | typeof Symbol.asyncIterator>,
    response: Pick<ServerResponse, 'writeHead' | 'setHeader' | 'end'>) => {
    let stage: CanaryStage = 'request-class';

    const progress = (next: CanaryStage) => {
      stage = next;
      diagnostics.stage(next);
    };

    try {
      diagnostics.mark('requestSeen');
      progress('request-class');
      assert.equal(classifyCanaryRequest(request.method, request.url, diagnostics), true);
      diagnostics.mark('requestClassAccepted');
      progress('request-body');

      let body = '';

      for await (const chunk of request) {
        body += chunk;
        assert.ok(body.length <= 2_000_000);
      }

      const parsed = JSON.parse(body);

      diagnostics.mark(parsed.stream === true ? 'streamingRequested' : 'jsonRequested');
      progress(protocol.phase === 'result' ? 'tool-response' : 'protocol');

      const result = protocol.response(parsed);

      if (protocol.phase === 'done') diagnostics.mark('toolResponseAccepted');

      if (parsed.stream) {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end(messageEvents(result.content, result.stop_reason));
      } else {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ id: 'msg_local_probe', type: 'message', role: 'assistant', model: 'claude-sonnet-4-6',
          ...result, usage: { input_tokens: 1, output_tokens: 1 } }));
      }
    } catch {
      diagnostics.fail(stage);
      response.writeHead(400);
      response.end();
    }
  };
}

/** Parent-only synthetic CLI run. Real credential gate in claude-qualification.ts is untouched. */
async function runNativeBashPreflight(diagnostics: CanaryDiagnostics) {
  diagnostics.stage('guard');
  assert.equal(process.env.TASK_WORKSPACE_NATIVE_CANARY, 'disposable-network-none');
  assert.equal(process.platform, 'linux');
  await lstat('/.dockerenv');
  assert.ok(process.send);

  for (const key of ['HOME', 'CLAUDE_CONFIG_DIR']) {
    const directory = process.env[key];

    assert.ok(directory?.startsWith('/tmp/canary-worker-'));
    assert.equal(await realpath(directory!), directory);
    assert.equal((await lstat(directory!)).mode & 0o077, 0);
    await access(directory!, 2);
  }

  diagnostics.stage('temporary-state');

  const root = await mkdtemp('/tmp/native-bash-canary-');
  const executable = '/opt/claude/claude';
  const env = runtimeEnvironment(path.join(root, 'home'), { toolchainPath: ['/usr/bin', '/bin', '/usr/local/bin'] });
  const protocol = new BashCanaryProtocol(path.join(root, 'receipt.json'));
  const canary = `synthetic-only-${randomUUID()}`;
  const server = createServer(canaryRequestHandler(protocol, diagnostics));
  let operation: CanaryStage = 'temporary-state';

  try {
    await mkdir(env.HOME, { mode: 0o700 });
    await mkdir(path.join(root, 'cwd'), { mode: 0o700 });

    operation = 'version';
    diagnostics.stage(operation);

    const version = execFileSync(executable, ['--version'], { env, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });

    assert.match(version, /^2\.1\.237(?:\s|$)/);
    diagnostics.mark('versionMatched');
    operation = 'listener';
    diagnostics.stage(operation);
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });

    const address = server.address();

    assert.ok(address && typeof address !== 'string');

    diagnostics.mark('listenerReady');
    operation = 'sdk-start';
    diagnostics.stage(operation);

    // Worker host constructs writable private HOME/config before this import.
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const { isolatedSdkRuntime } = await import('../agent-transport/claude-sdk.js');

    const stream = query({ prompt: 'Execute the single provided Bash probe, then finish.', options: isolatedSdkRuntime({
      cwd: path.join(root, 'cwd'), pathToClaudeCodeExecutable: executable,
      env: { ...env, CLAUDE_CONFIG_DIR: path.join(root, 'config'), CLAUDE_CODE_OAUTH_TOKEN: canary,
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${address.port}`, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
      tools: ['Bash'], permissionMode: 'default', settingSources: [], persistSession: false, maxTurns: 2,
      canUseTool: async (name, input) => {
        if (diagnostics.permission(protocol.admit(name, input))) {
          return { behavior: 'allow', updatedInput: input };
        }

        return { behavior: 'deny', message: 'Not the fixed canary probe' };
      },
      stderr: () => {}, // Custom isolated spawn discards native stderr; not observable here.
    }) });

    operation = 'native-result';

    try {
      for await (const message of stream) {
        if (message.type === 'system' && message.subtype === 'init') diagnostics.mark('nativeInitSeen');

        if (message.type === 'result') {
          diagnostics.terminal(message.subtype === 'success' && message.is_error === false);
        }
      }
    } finally {
      stream.close();
    }

    if (protocol.admitted !== 1) diagnostics.fail('permission-dispatch');
    else if (protocol.phase !== 'done') diagnostics.fail('tool-response');

    diagnostics.stage('native-result');
    await compareCanaryReceipt(protocol, diagnostics);

    // Existing rejections are propagated by outcome(), not recorded as new errors.
    if (!diagnostics.failed && !diagnostics.receipt().filesystemMatched) diagnostics.fail('filesystem-match');

    return { nativeBashRan: true, syntheticOAuthPresent: protocol.observed!, realCredentialQualified: false };
  } catch {
    diagnostics.fail(operation);

    throw Error('Canary rejected');
  } finally {
    diagnostics.stage('cleanup');

    try {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    } catch {
      diagnostics.fail('cleanup');

      throw Error('Canary cleanup rejected');
    }
  }
}

/** Only the closed diagnostic receipt crosses this boundary, never caught errors. */
export async function nativeBashPreflight() {
  const diagnostics = new CanaryDiagnostics();

  try {
    const result = await runNativeBashPreflight(diagnostics);

    return diagnostics.outcome(result.syntheticOAuthPresent);
  } catch {
    // Unexpected propagation is never attributed using concurrent request progress.
    diagnostics.fail('worker-boundary');

    return diagnostics.outcome(false);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--contained-canary-worker' && process.send) {
    const receipt = await nativeBashPreflight();

    process.send(receipt, () => process.disconnect());
    process.exitCode = 'probeFailed' in receipt ? 1 : 0;
  } else {
    const receipt = await launchCanaryWorker().catch(() => {
      const diagnostics = new CanaryDiagnostics();

      diagnostics.fail('worker-boundary');

      return diagnostics.outcome(false);
    });

    console.log(JSON.stringify(receipt));
    process.exitCode = 'probeFailed' in receipt ? 1 : 0;
  }
}
