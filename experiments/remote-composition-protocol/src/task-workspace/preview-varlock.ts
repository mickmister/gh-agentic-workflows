import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, type Server } from 'node:https';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';

export type VarlockObservation = {
  command: string[];
  exit: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
};
export type VarlockCompatibility = {
  version: '1.26.0';
  placeholder: 'observed' | 'blocked';
  substitution: 'not-attempted' | 'observed' | 'blocked';
  blocker?: string;
  receiverProof?: { received: boolean; authorizationMatches: boolean; requestMatches: boolean };
  childExecuted: boolean;
  childProof?: { executed: boolean; hasValue: boolean; rawValueReceived: boolean; publicLabelMatches: boolean; ambientAbsent: boolean };
  observations: VarlockObservation[];
};

/** Offline compatibility probe, NOT a production proxy, credential adapter or sandbox.
 * Uses installed public CLI only, an explicit synthetic schema, a fresh HOME and
 * a child with no networking. Raw observations belong only in private evidence.
 */
export async function probePreviewVarlock(cli: string, mode: 'placeholder' | 'substitution' = 'placeholder'): Promise<VarlockCompatibility> {
  if (!isAbsolute(cli)) throw Error('Absolute installed CLI path required');

  const packageRoot = resolve(dirname(cli), '..');
  const metadata = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')) as { name: string; version: string };

  if (metadata.name !== 'varlock' || metadata.version !== '1.26.0') throw Error('This probe qualifies only installed Varlock 1.26.0');

  const root = await mkdtemp(join(tmpdir(), 'preview-varlock-'));
  const home = join(root, 'home');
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

  async function run(args: string[]): Promise<VarlockObservation> {
    const command = [process.execPath, cli, ...args];
    const observation = await new Promise<VarlockObservation>((resolveResult, reject) => {
      const processChild = spawn(command[0], command.slice(1), { cwd: fixture, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      // Supervision only: this is not a product timeout or a retry policy.
      const timer = setTimeout(() => {
        if (processChild.pid) {
          try { process.kill(-processChild.pid, 'SIGTERM'); } catch { /* Process already exited. */ }
        }
      }, 20_000);

      processChild.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
      processChild.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
      processChild.on('error', () => { clearTimeout(timer); reject(Error('Installed CLI launch failed')); });
      processChild.on('close', (exit, signal) => {
        clearTimeout(timer);
        resolveResult({ command, exit, signal, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') });
      });
    });

    observations.push(observation);

    return observation;
  }

  try {
    for (const directory of [home, fixture, certs]) await mkdir(directory, { mode: 0o700 });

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

    if (mode === 'substitution') {
      const key = join(root, 'receiver-key.pem');
      const certificate = join(root, 'receiver-cert.pem');

      // Ephemeral test identity only; no system trust changes or verification bypass.
      await promisify(execFile)('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
        '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', certificate], { cwd: fixture, env });
      Object.assign(env, { NODE_EXTRA_CA_CERTS: certificate });
      receiver = createServer({ key: await readFile(key), cert: await readFile(certificate) }, (request, response) => {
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

    const rules = await run(['proxy', 'rules', '--path', schema]);

    if (mode === 'substitution' && (!/egress mode: strict/.test(rules.stdout) || !/Rules \(1\)/.test(rules.stdout) ||
      !rules.stdout.includes('127.0.0.1') || !rules.stdout.includes('/preview') || !rules.stdout.includes('[POST]') || !rules.stdout.includes('→ inject PREVIEW_SYNTHETIC_SECRET'))) {
      return { version: '1.26.0', placeholder: 'blocked', substitution: 'blocked', blocker: 'Installed effective rule did not confirm strict loopback POST routing to the synthetic item; request not sent', childExecuted: false, receiverProof, observations };
    }

    if (rules.exit !== 0 || rules.signal) return { version: '1.26.0', placeholder: 'blocked', substitution: 'not-attempted', childExecuted: false, observations };

    // Public CLI defaults loopback. No --expose, remote broker, persistent CA,
    // sandbox, trust-store install, or child request. Explicit path avoids repo discovery.
    const execution = await run(['proxy', 'run', '--new', '--no-allow-reload', '--path', schema,
      '--cert-dir', certs, '--inject', 'vars', '--', process.execPath, child]);
    let delivered: { executed: boolean; hasValue: boolean; rawValueReceived: boolean; publicLabelMatches: boolean; ambientAbsent: boolean } | undefined;

    try {
      delivered = JSON.parse(await readFile(proof, 'utf8')) as typeof delivered;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }

    const observed = execution.exit === 0 && !execution.signal && delivered?.executed && delivered.hasValue && !delivered.rawValueReceived && delivered.publicLabelMatches && delivered.ambientAbsent;

    const substituted = observed && receiverProof.received && receiverProof.authorizationMatches && receiverProof.requestMatches;

    return { version: '1.26.0', placeholder: observed ? 'observed' : 'blocked',
      substitution: mode === 'placeholder' ? 'not-attempted' : substituted ? 'observed' : 'blocked',
      ...(mode === 'substitution' ? { receiverProof, ...(substituted ? {} : { blocker: 'Installed CLI did not complete verified TLS substitution to the owned receiver; inspect private command diagnostics' }) } : {}),
      childExecuted: delivered?.executed === true, childProof: delivered, observations };
  } finally {
    if (receiver) {
      receiver.closeAllConnections();
      await new Promise<void>(resolveClose => receiver!.close(() => resolveClose()));
    }

    await rm(root, { recursive: true, force: true });
  }
}
