import { fixturePrompt, fixtureReply } from './preview-varlock-messages.js';

export type BindingProof = {
  inheritedProxyLoopback: boolean; inheritedNodeTrustsProxy: boolean; inheritedNodeTrustsReceiver: boolean;
  inheritedBypassesLoopback: boolean; proxyCaAvailable: boolean; separateTrust: boolean;
  childTrustsProxyOnly: boolean; childBypassEmpty: boolean; placeholderPresent: boolean; placeholderIsRaw: boolean;
};

/** Generated ordinary child launcher; never a proxy. All diagnostics are booleans. */
export function bindingChild(options: { proof: string; proxyCa: string; receiverCa: string; native: boolean; nativeArgs: string[]; wrongClientCa?: boolean; nativeCommand?: string; nativeLaunchArgs?: string[] }): string {
  return `const fs = require('node:fs');
const {spawn} = require('node:child_process');
const {X509Certificate} = require('node:crypto');
const proxyCa = ${JSON.stringify(options.proxyCa)};
const receiverCa = ${JSON.stringify(options.receiverCa)};
let proxy = false;
try { const p = new URL(process.env.HTTPS_PROXY || process.env.https_proxy); proxy = p.protocol === 'http:' && p.hostname === '127.0.0.1' && !!p.port; } catch {}
const same = (a,b) => { try {return fs.readFileSync(a).equals(fs.readFileSync(b));} catch {return false;} };
let available = false;
try {new X509Certificate(fs.readFileSync(proxyCa)); available = true;} catch {}
const inheritedBypass = [process.env.NO_PROXY, process.env.no_proxy].some(v => !!v && v.split(',').some(s => ['*','127.0.0.1','localhost','.localhost','127.0.0.0/8'].includes(s.trim())));
const value = process.env.ANTHROPIC_API_KEY;
const proof = {inheritedProxyLoopback:proxy,inheritedNodeTrustsProxy:same(process.env.NODE_EXTRA_CA_CERTS,proxyCa),inheritedNodeTrustsReceiver:same(process.env.NODE_EXTRA_CA_CERTS,receiverCa),inheritedBypassesLoopback:inheritedBypass,proxyCaAvailable:available,separateTrust:available&&!same(proxyCa,receiverCa),childTrustsProxyOnly:false,childBypassEmpty:false,placeholderPresent:typeof value==='string'&&!!value,placeholderIsRaw:value==='synthetic-fixture-value-not-auth'};
// Child-only overrides. The already-running Varlock process keeps receiver trust.
const env = {...process.env,NODE_EXTRA_CA_CERTS:${options.wrongClientCa ? 'receiverCa' : 'proxyCa'},SSL_CERT_FILE:${options.wrongClientCa ? 'receiverCa' : 'proxyCa'},CURL_CA_BUNDLE:${options.wrongClientCa ? 'receiverCa' : 'proxyCa'},NO_PROXY:'',no_proxy:''};
proof.childTrustsProxyOnly = same(env.NODE_EXTRA_CA_CERTS,proxyCa) && !same(env.NODE_EXTRA_CA_CERTS,receiverCa);
proof.childBypassEmpty = env.NO_PROXY === '' && env.no_proxy === '';
fs.writeFileSync(${JSON.stringify(options.proof)}, JSON.stringify(proof));
if (!proxy || !available || !proof.separateTrust || !proof.placeholderPresent || proof.placeholderIsRaw) process.exit(9);
${options.native ? `const child = spawn(${JSON.stringify(options.nativeCommand ?? '/opt/claude/claude')},${JSON.stringify(options.nativeLaunchArgs ?? options.nativeArgs)},{env,stdio:['ignore','pipe','pipe']});
child.stdout.pipe(process.stdout);child.stderr.pipe(process.stderr);
child.on('error',()=>process.exitCode=10);child.on('close',(code)=>process.exitCode=code===0?0:11);` : `// curl uses its standard HTTPS_PROXY/NO_PROXY/CA environment handling, not forced CONNECT.
const child = spawn('/usr/bin/curl',['--silent','--show-error','--fail','--config','-'],{env,stdio:['pipe','pipe','pipe']});
let reply='';child.stdout.on('data',chunk=>reply+=chunk);child.stderr.resume();
const body=JSON.stringify({model:'claude-sonnet-4-6',max_tokens:32,messages:[{role:'user',content:${JSON.stringify(fixturePrompt)}}],tools:[]});
const quote = value => JSON.stringify(value);
child.stdin.end('url = '+quote(process.env.ANTHROPIC_BASE_URL+'/v1/messages')+'\\nrequest = "POST"\\nheader = '+quote('x-api-key: '+value)+'\\nheader = "content-type: application/json"\\ndata = '+quote(body)+'\\n');
child.on('error',()=>process.exitCode=12);child.on('close',code=>{process.exitCode=code===0&&reply.includes(${JSON.stringify(fixtureReply)})?0:13;});`}
`;
}
