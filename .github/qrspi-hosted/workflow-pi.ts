// Spec Kit Pi hook: no scheduling, role allowlist or methodology decisions.
import { spawn } from 'node:child_process';
import { mkdir, copyFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { assert } from './core.ts';
import { verifyNative } from './pi.ts';
const args = process.argv.slice(2);
assert(args[0] === '-p' && typeof args[1] === 'string' && (args.length === 2 || args.slice(2).join(' ') === '--mode json'), 'Unexpected Pi invocation');
const [role,...body] = args[1].split('\n');
assert(/^[\w-]+$/.test(role) && body.join('\n').trim(), 'Invalid role or prompt');
const id = randomUUID(), dir = join(process.env.HOME!,'pi-sessions',id);
await mkdir(dir,{recursive:true,mode:0o700});
await copyFile(join(process.env.PI_CODING_AGENT_DIR!,'models.json'),join(dir,'models.json'));
const env: NodeJS.ProcessEnv = {HOME:dir,PI_CODING_AGENT_DIR:dir,WORKSPACE_AGENT_ROLE:'worker'};
for(const key of ['PATH','INFERENCE_BASE_URL','INFERENCE_API_KEY','CF_ACCESS_CLIENT_ID','CF_ACCESS_CLIENT_SECRET','WORKFLOW_MODEL','QRSPI_MODEL'])
  if(process.env[key]) env[key] = process.env[key];
await writeFile(join(dir,'identity.json'),JSON.stringify({schemaVersion:1,id,role,launcherPid:process.pid,tools:[],parent:process.env.HOME}),{mode:0o600});
const native = join(dir,'session.jsonl');
const child = spawn(process.execPath,[fileURLToPath(new URL('pi-launch.ts',import.meta.url)),'--mode','json','--print','--session',native],{cwd:dir,env,stdio:['pipe','pipe','pipe']});
let stdout='',stderr='',bytes=0;
for(const [stream,name] of [[child.stdout,'out'],[child.stderr,'err']] as const) stream.on('data',chunk=>{
  bytes+=chunk.length;
  if(bytes>2_000_000) child.kill('SIGTERM');
  else if(name==='out') stdout+=chunk; else stderr+=chunk;
});
// This adapter grants no workspace, shell, MCP or delegation tools.
child.stdin.end(`You are the graph-assigned ${role}, not an orchestrator. No tools or delegation are authorized.\n${body.join('\n')}`);
const code = await new Promise<number|null>((ok,fail)=>{child.once('error',fail);child.once('close',ok);});
await writeFile(join(dir,'output.json'),JSON.stringify({stdout,stderr,code,truncated:bytes>2_000_000}),{mode:0o600});
assert(code===0 && bytes<=2_000_000,'Native Pi failed or output truncated');
const verification=verifyNative((await readFile(native,'utf8')).split('\n'));
console.log(JSON.stringify({schemaVersion:1,id,role,nativeVerified:true,verification,methodologyAcceptance:null}));
