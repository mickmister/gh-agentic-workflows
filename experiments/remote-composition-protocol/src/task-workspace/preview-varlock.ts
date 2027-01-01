import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, type Server } from 'node:https';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fixturePrompt, fixtureReply, messagesHandler, requireNativeContainer, proxyProof, qualifiesMessages, type ProxyProof, type MessagesProof } from './preview-varlock-messages.js';

import { classifyNativeDiagnostics, type NativeDiagnostics } from './preview-varlock-diagnostics.js';
import { projectNativeResult } from './preview-varlock-native-result.js';
import { newReadProof, readContents, readHandler, readPrompt, qualifiesRead, type ReadProof } from './preview-varlock-read.js';
import type { ImplementContract } from '../agent-transport/preview-implement.js';
import { changesSchema, type Changes } from '../local-runner/develop/contracts.js';
import type { ImplementProof } from './preview-varlock-implement.js';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { editHandler, matchingEditSummary, type EditProof } from './preview-varlock-edit.js';
import { bindingChild, type BindingProof } from './preview-varlock-binding.js';

export type VarlockObservation = {
  command: string[];
  exit: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  supervisionTimedOut?: boolean;
};
export type VarlockCompatibility = {
  version: '1.26.0';
  placeholder: 'observed' | 'blocked' | 'unobserved';
  substitution: 'not-attempted' | 'observed' | 'blocked';
  blocker?: string;
  messagesProof?: MessagesProof;
  readProof?: ReadProof;
  implementProof?: ImplementProof;
  implementationChanges?: Changes;
  editProof?: EditProof;
  implementStages?: { sessionObserved: boolean; terminalSuccess: boolean; changesExact: boolean; qualified: boolean };
  nativeReplyObserved?: boolean;
  nativeDiagnostics?: NativeDiagnostics;
  bindingProof?: BindingProof;
  proxyProof?: ProxyProof;
  receiverProof?: { received: boolean; authorizationMatches: boolean; requestMatches: boolean };
  childExecuted: boolean | 'unobserved';
  childProof?: { executed: boolean; hasValue: boolean; rawValueReceived: boolean; publicLabelMatches: boolean; ambientAbsent: boolean };
  observations: VarlockObservation[];
  nativeStages?: Array<{ stage: 'rules' | 'execution'; status: 'completed' | 'failed' | 'signaled' | 'unobserved'; supervisionTimedOut: boolean }>;
};

/** Offline compatibility probe, NOT a production proxy, credential adapter or sandbox.
 * Uses installed public CLI only, an explicit synthetic schema, a fresh HOME and
 * a child with no networking. Raw observations belong only in private evidence.
 */
export type PreviewContinuation = { home: string; history?: unknown[]; edited: boolean };

export async function probePreviewVarlock(cli: string, mode: 'placeholder' | 'substitution' | 'messages-controlled' | 'messages-standard' | 'messages-wrong-ca' | 'messages-native' | 'messages-native-read' | 'messages-native-implement' = 'placeholder', contract?: ImplementContract, edit = false, continuation?: PreviewContinuation): Promise<VarlockCompatibility> {
  if (continuation && (!contract || mode !== 'messages-native-implement' || !isAbsolute(continuation.home) || (!edit && (!continuation.edited || !continuation.history?.length)))) throw Error('Missing original edit continuation');

  if (edit && !contract) throw Error('Edit requires bound contract');

  if (contract && mode !== 'messages-native-implement') throw Error('Implementation contract requires implementation lane');

  if (mode !== 'messages-native' && mode !== 'messages-native-read' && mode !== 'messages-native-implement') return runPreviewVarlock(cli, mode);

  try {
    const result = await runPreviewVarlock(cli, mode, contract, edit, continuation);

    if (continuation && edit) continuation.edited = result.substitution === 'observed' && !!continuation.history?.length;

    return { ...projectNativeResult(result), ...(result.editProof ? { editProof: result.editProof } : {}), ...(contract && result.implementationChanges ? { implementationChanges: result.implementationChanges } : {}) };
  } catch {
    // Guard, metadata, version, launch and cleanup exceptions may include paths.
    throw Error('Native fixture prerequisite or execution failed; no raw diagnostics returned');
  }
}

async function runPreviewVarlock(cli: string, mode: 'placeholder' | 'substitution' | 'messages-controlled' | 'messages-standard' | 'messages-wrong-ca' | 'messages-native' | 'messages-native-read' | 'messages-native-implement', contract?: ImplementContract, edit = false, continuation?: PreviewContinuation): Promise<VarlockCompatibility> {
  if (!isAbsolute(cli)) throw Error('Absolute installed CLI path required');

  const packageRoot = resolve(dirname(cli), '..');
  const metadata = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')) as { name: string; version: string };

  if (metadata.name !== 'varlock' || metadata.version !== '1.26.0') throw Error('This probe qualifies only installed Varlock 1.26.0');

  const editProof: EditProof = { requests: 0, invalidated: false, shapes: [], completed: false };
  const implementCanary = mode === 'messages-native-implement';
  const implementProof: ImplementProof = { requests: 0, firstAccepted: false, acknowledgement: false, replySent: false, invalidated: false };
  const readCanary = mode === 'messages-native-read';
  const readProof = newReadProof();
  const native = mode === 'messages-native' || readCanary || implementCanary;
  const messages = native || mode === 'messages-controlled' || mode === 'messages-standard' || mode === 'messages-wrong-ca';
  const binding = native || mode === 'messages-standard' || mode === 'messages-wrong-ca';
  const nativeArgs = ['--bare', '--system-prompt', 'Respond only to the fixed offline test.', '-p', fixturePrompt, '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    '--setting-sources', '', '--no-session-persistence', '--output-format', 'text'];

  if (readCanary) {
    nativeArgs[nativeArgs.indexOf('-p') + 1] = readPrompt;
    nativeArgs[nativeArgs.indexOf('--tools') + 1] = 'Read';
    nativeArgs.push('--allowedTools', 'Read');
  }

  if (native) await requireNativeContainer();

  // Keep ESM-only SDK/adapter dependencies out of all baseline import paths.
  // Implementation modules are loaded only after native container admission.
  const implementation = implementCanary ? await import('./preview-varlock-implement.js') : undefined;

  const root = await mkdtemp(join(tmpdir(), 'preview-varlock-'));
  const home = continuation?.home ?? join(root, 'home');
  const fixture = join(root, 'fixture');
  const certs = join(root, 'certs');
  const proof = join(root, 'child-proof.json');
  const schema = join(fixture, '.env.schema');
  const child = join(fixture, 'child.cjs');
  const env = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, XDG_CONFIG_HOME: home,
    XDG_CACHE_HOME: join(home, 'cache'), XDG_DATA_HOME: join(home, 'data'), TMPDIR: root, LANG: 'C.UTF-8' };
  const observations: VarlockObservation[] = [];
  let receiver: Server | undefined;
  const receiverProof = { received: false, authorizationMatches: false, requestMatches: false };
  const synthetic = 'synthetic-fixture-value-not-auth';
  const messagesProof: MessagesProof = { received: false, authenticationMatches: false, requestAccepted: false, replySent: false };

  async function run(args: string[]): Promise<VarlockObservation> {
    const command = [process.execPath, cli, ...args];
    const observation = await new Promise<VarlockObservation>((resolveResult, reject) => {
      const processChild = spawn(command[0], command.slice(1), { cwd: fixture, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let supervisionTimedOut = false;
      // Supervision only: this is not a product timeout or a retry policy.
      const timer = setTimeout(() => {
        supervisionTimedOut = true;

        if (processChild.pid) {
          try { process.kill(-processChild.pid, 'SIGTERM'); } catch { /* Process already exited. */ }
        }
      }, 20_000);

      processChild.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
      processChild.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
      processChild.on('error', () => { clearTimeout(timer); reject(Error('Installed CLI launch failed')); });
      processChild.on('close', (exit, signal) => {
        clearTimeout(timer);
        resolveResult({ command, exit, signal, supervisionTimedOut, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') });
      });
    });

    observations.push(observation);

    return observation;
  }

  try {
    for (const directory of [home, fixture, certs]) await mkdir(directory, { mode: 0o700, recursive: true });

    if (readCanary) await writeFile(join(fixture, 'preview-read.txt'), readContents, { mode: 0o400, flag: 'wx' });

    // Only public README schema syntax. No provider endpoints, imports, plugins,
    // exec resolvers, vaults, real auth, or guessed @proxy policy declarations.
    await writeFile(schema, '# @sensitive @type=string\nPREVIEW_SYNTHETIC_SECRET=synthetic-fixture-value-not-auth\n\n# @public\nPREVIEW_PUBLIC_LABEL=offline-fixture\n');
    await writeFile(child, `const fs = require('node:fs');
const value = process.env.PREVIEW_SYNTHETIC_SECRET;
fs.writeFileSync(${JSON.stringify(proof)}, JSON.stringify({
  executed: true,
  hasValue: typeof value === 'string' && value.length > 0,
  rawValueReceived: value === 'synthetic-fixture-value-not-auth',
  publicLabelMatches: process.env.PREVIEW_PUBLIC_LABEL === 'offline-fixture',
  ambientAbsent: process.env.PREVIEW_VARLOCK_TEST_AMBIENT === undefined
}));
`);

    if (mode !== 'placeholder') {
      const key = join(root, 'receiver-key.pem');
      const certificate = join(root, 'receiver-cert.pem');

      // Ephemeral test identity only; no system trust changes or verification bypass.
      await promisify(execFile)('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
        '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', certificate], { cwd: fixture, env });
      Object.assign(env, { NODE_EXTRA_CA_CERTS: certificate });
      receiver = createServer({ key: await readFile(key), cert: await readFile(certificate) }, edit ? editHandler(editProof, synthetic, contract!.work.cwd, continuation ? history => { continuation.history = history; } : undefined) : implementation ? implementation.implementHandler(implementProof, synthetic, contract?.work.cwd ?? fixture, contract, continuation?.history) : readCanary ? readHandler(readProof, synthetic, join(fixture, 'preview-read.txt')) : messages ? messagesHandler(messagesProof, synthetic, native ? 'native' : 'controlled') : (request, response) => {
        receiverProof.received = true;
        receiverProof.authorizationMatches = request.headers.authorization === `Bearer ${synthetic}`;
        receiverProof.requestMatches = request.url === '/preview' && request.method === 'POST';
        request.resume();
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ ok: receiverProof.authorizationMatches && receiverProof.requestMatches }));
      });
      await new Promise<void>((resolveListen, reject) => {
        receiver!.once('error', reject);
        receiver!.listen(0, '127.0.0.1', resolveListen);
      });
      const address = receiver.address();

      if (!address || typeof address === 'string') throw Error('No loopback receiver port');

      await writeFile(schema, '# @proxyConfig={egress="strict"}\n# ---\n\n# @sensitive\n# @proxy(domain="127.0.0.1", path="/preview", method=[POST], substituteIn=["header:authorization"])\nPREVIEW_SYNTHETIC_SECRET=synthetic-fixture-value-not-auth\n\n# @public\nPREVIEW_PUBLIC_LABEL=offline-fixture\n');
      // Ordinary CONNECT/TLS HTTP client, not a proxy implementation. Literal
      // loopback on both hops; verification stays on with the disposable proxy CA.
      await writeFile(child, `const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const tls = require('node:tls');
const value = process.env.PREVIEW_SYNTHETIC_SECRET;
fs.writeFileSync(${JSON.stringify(proof)}, JSON.stringify({executed:true,hasValue:!!value,rawValueReceived:value===${JSON.stringify(synthetic)},publicLabelMatches:process.env.PREVIEW_PUBLIC_LABEL==='offline-fixture',ambientAbsent:process.env.PREVIEW_VARLOCK_TEST_AMBIENT===undefined}));
const proxy = new URL(process.env.HTTPS_PROXY || process.env.https_proxy);
if (!['127.0.0.1','localhost','[::1]'].includes(proxy.hostname)) throw Error('Nonloopback proxy refused');
const connect = http.request({host:'127.0.0.1',port:proxy.port,method:'CONNECT',path:'127.0.0.1:${address.port}'});
connect.on('error',()=>process.exitCode=2);
connect.on('connect',(response,socket,head)=>{
  if(response.statusCode!==200){socket.destroy();process.exitCode=3;return;}
  if(head.length)socket.unshift(head);
  const secured=tls.connect({socket,host:'127.0.0.1',ca:fs.readFileSync(${JSON.stringify(join(certs, 'ca-cert.pem'))}),rejectUnauthorized:true});
  secured.on('error',()=>process.exitCode=4);
  secured.once('secureConnect',()=>{
    const agent=new https.Agent({keepAlive:false});
    agent.createConnection=()=>secured;
    const request=https.request({host:'127.0.0.1',port:${address.port},path:'/preview',method:'POST',agent,headers:{authorization:'Bearer '+value}},res=>{
      let body='';res.on('data',chunk=>body+=chunk);res.on('end',()=>{if(res.statusCode!==200||body!=='{"ok":true}')process.exitCode=5;agent.destroy();});
    });
    request.on('error',()=>{process.exitCode=6;agent.destroy();});request.end();
  });
});connect.end();
`);
    }

    if (messages) {
      const address = receiver!.address();

      if (!address || typeof address === 'string') throw Error('No Messages receiver');

      await writeFile(schema, `# @proxyConfig={egress="strict"}\n# ---\n\n# @sensitive\n# @proxy(domain="127.0.0.1", path="/v1/messages", method=[POST], substituteIn=["header:x-api-key"])\nANTHROPIC_API_KEY=${synthetic}\n\n# @public\nANTHROPIC_BASE_URL=https://127.0.0.1:${address.port}\n\n# @public\nPREVIEW_PUBLIC_LABEL=offline-fixture\n`);

      if (!native) {
        const client = await readFile(child, 'utf8');

        await writeFile(child, client.replaceAll('process.env.PREVIEW_SYNTHETIC_SECRET', 'process.env.ANTHROPIC_API_KEY')
          .replaceAll("path:'/preview'", "path:'/v1/messages'")
          .replace("authorization:'Bearer '+value", "'x-api-key':value,'content-type':'application/json'")
          .replace("body!=='{\"ok\":true}'", `!body.includes('${fixtureReply}')`)
          .replace('request.end();', `request.end(JSON.stringify({model:'claude-sonnet-4-6',max_tokens:32,messages:[{role:'user',content:${JSON.stringify(fixturePrompt)}}],tools:[]}));`));
      } else {
        // Guard ran before any fixture/native work. Public pinned executable only.
        const version = await promisify(execFile)('/opt/claude/claude', ['--version'], { cwd: fixture, env });

        if (!/^2\.1\.237(?:\s|$)/.test(version.stdout)) throw Error('Pinned Claude 2.1.237 required');

        Object.assign(env, { CLAUDE_CONFIG_DIR: join(home, 'claude'), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
      }
    }

    if (binding) await writeFile(child, bindingChild({ proof: join(root, 'binding-proof.json'),
      proxyCa: join(certs, 'ca-cert.pem'), receiverCa: join(root, 'receiver-cert.pem'), native, nativeArgs, wrongClientCa: mode === 'messages-wrong-ca',
      ...(implementCanary ? { nativeCommand: process.execPath, nativeLaunchArgs: ['--import', createRequire(import.meta.url).resolve('tsx/esm'), fileURLToPath(new URL('../agent-transport/preview-implement-child.ts', import.meta.url))] } : {}) }));

    if (implementCanary) Object.assign(env, { PREVIEW_VARLOCK_NATIVE: 'parent-network-none', ...(continuation ? { PREVIEW_IMPLEMENT_CONTINUITY: '1' } : {}) });

    if (contract) {
      await writeFile(join(fixture, 'contract.json'), JSON.stringify(contract), { mode: 0o600 });
      Object.assign(env, { PREVIEW_IMPLEMENT_CONTRACT: join(fixture, 'contract.json'), PREVIEW_IMPLEMENT_RESULT: join(fixture, 'result.json'), ...(edit ? { PREVIEW_IMPLEMENT_EDIT: '1' } : continuation ? { PREVIEW_IMPLEMENT_RESUME: '1' } : {}) });
    }

    const rules = await run(['proxy', 'rules', '--path', schema]);

    if (mode !== 'placeholder' && (!/egress mode: strict/.test(rules.stdout) || !/Rules \(1\)/.test(rules.stdout) ||
      !rules.stdout.includes('127.0.0.1') || !rules.stdout.includes(messages ? '/v1/messages' : '/preview') || !rules.stdout.includes('[POST]') || !rules.stdout.includes(messages ? '→ inject ANTHROPIC_API_KEY' : '→ inject PREVIEW_SYNTHETIC_SECRET'))) {
      return { version: '1.26.0', placeholder: native ? 'unobserved' : 'blocked', substitution: 'blocked', blocker: 'Installed effective rule did not confirm strict loopback POST routing to the synthetic item; request not sent', childExecuted: false, receiverProof, observations };
    }

    if (rules.exit !== 0 || rules.signal) return { version: '1.26.0', placeholder: native ? 'unobserved' : 'blocked', substitution: 'not-attempted', childExecuted: false, observations };

    // Public CLI defaults loopback. No --expose, remote broker, persistent CA,
    // sandbox, trust-store install, or child request. Explicit path avoids repo discovery.
    const execution = await run(['proxy', 'run', '--new', '--no-allow-reload', '--path', schema,
      '--cert-dir', certs, '--inject', 'vars', '--', process.execPath, child]);
    let bindingProof: BindingProof | undefined;

    if (binding) {
      try { bindingProof = JSON.parse(await readFile(join(root, 'binding-proof.json'), 'utf8')) as BindingProof; } catch { /* No child proof: qualification stays closed. */ }
    }

    let delivered: { executed: boolean; hasValue: boolean; rawValueReceived: boolean; publicLabelMatches: boolean; ambientAbsent: boolean } | undefined;

    try {
      delivered = JSON.parse(await readFile(proof, 'utf8')) as typeof delivered;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }

    const observed = execution.exit === 0 && !execution.signal && delivered?.executed && delivered.hasValue && !delivered.rawValueReceived && delivered.publicLabelMatches && delivered.ambientAbsent;

    const nativeReplyObserved = native && execution.exit === 0 && !execution.signal && execution.stdout.trim() === (edit ? 'PREVIEW_EDIT_OFFLINE_OK' : implementation ? implementation.implementReply : fixtureReply);

    const readSummary = readCanary || implementCanary ? execution.stderr : '';
    const participation = proxyProof(execution.stderr);
    const nativeDiagnostics = native ? classifyNativeDiagnostics(execution.stdout, execution.stderr, execution.supervisionTimedOut) : undefined;

    // Do not return native output/session payloads even from the synthetic run.
    if (native) {
      execution.stdout = '';
      execution.stderr = '';
    }

    let implementStages: VarlockCompatibility['implementStages'];

    if (implementCanary) {
      const records = readSummary.split('\n').filter(line => line.startsWith('{"stage":"implement",'));

      if (records.length === 1) {
        try {
          const value = JSON.parse(records[0]);

          implementStages = { sessionObserved: value.sessionObserved === true, terminalSuccess: value.terminalSuccess === true,
            changesExact: value.changesExact === true, qualified: value.qualified === true };
        } catch { /* Missing proof fails closed. */ }
      }
    }

    const implementMatched = implementCanary && /^Proxy session \S+ summary: req=2 matched=2 blocked=0\s*$/m.test(readSummary) &&
      (readSummary.match(/^Proxy session .* summary:/gm) ?? []).length === 1;

    if (edit) editProof.summaryMatches = matchingEditSummary(readSummary);

    const substituted = edit ? execution.exit === 0 && nativeReplyObserved && editProof.completed && !editProof.invalidated && editProof.requests === 3 &&
      editProof.summaryMatches === true && !!bindingProof?.childTrustsProxyOnly && bindingProof.childBypassEmpty && !bindingProof.placeholderIsRaw : implementCanary ? implementMatched && implementProof.requests === 2 && implementProof.firstAccepted && implementProof.acknowledgement && implementProof.replySent && !implementProof.invalidated && nativeReplyObserved && implementStages?.qualified === true &&
      implementStages.sessionObserved && implementStages.terminalSuccess && implementStages.changesExact &&
      !!bindingProof?.childTrustsProxyOnly && bindingProof.childBypassEmpty && !bindingProof.placeholderIsRaw : readCanary ? qualifiesRead(readProof, execution.stderr || readSummary, execution.exit, execution.signal,
      nativeReplyObserved && !!bindingProof?.childTrustsProxyOnly && bindingProof.childBypassEmpty && !bindingProof.placeholderIsRaw) : messages ? qualifiesMessages(messagesProof, participation, execution.exit, execution.signal, binding ? !!bindingProof?.childTrustsProxyOnly && bindingProof.childBypassEmpty && !bindingProof.placeholderIsRaw && (native ? nativeReplyObserved : true) : observed === true) :
      observed && receiverProof.received && receiverProof.authorizationMatches && receiverProof.requestMatches;

    return { version: '1.26.0', placeholder: native ? 'unobserved' : binding ? bindingProof?.placeholderPresent && !bindingProof.placeholderIsRaw ? 'observed' : 'blocked' : observed ? 'observed' : 'blocked',
      substitution: mode === 'placeholder' ? 'not-attempted' : substituted ? 'observed' : 'blocked',
      ...(messages && !readCanary && !implementCanary ? { messagesProof, nativeReplyObserved, proxyProof: participation } : {}),
      ...(readCanary || implementCanary ? { nativeReplyObserved } : {}),
      ...(edit ? { editProof } : {}),
      ...(implementCanary ? { implementProof, implementStages, ...(contract && !edit && substituted ? { implementationChanges: changesSchema.parse(JSON.parse(await readFile(join(fixture, 'result.json'), 'utf8'))) } : {}) } : {}),
      ...(readCanary ? { readProof } : {}),
      ...(native ? { nativeDiagnostics } : {}),
      ...(binding ? { bindingProof } : {}),
      ...(mode !== 'placeholder' ? { receiverProof, ...(substituted ? {} : { blocker: native ? 'Native qualification blocked; structured diagnostic hints are not proof of root cause' : 'Installed CLI did not complete verified TLS substitution to the owned receiver; inspect private command diagnostics' }) } : {}),
      childExecuted: native ? nativeReplyObserved ? true : 'unobserved' : binding ? !!bindingProof : delivered?.executed === true, childProof: delivered, observations };
  } finally {
    if (receiver) {
      receiver.closeAllConnections();
      await new Promise<void>(resolveClose => receiver!.close(() => resolveClose()));
    }

    await rm(root, { recursive: true, force: true });
  }
}
