// Spec Kit Pi hook: no scheduling, role allowlist or methodology decisions.
import { spawn } from 'node:child_process';
import { mkdir, copyFile, readFile, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { digest, path } from './workflow-contract.ts';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { assert } from './core.ts';
import { verifyNative } from './pi.ts';
const args = process.argv.slice(2);
const modelIndex=args.indexOf('--model');
const model=modelIndex>=0 ? args[modelIndex+1] : undefined;
if(modelIndex>=0) { assert(typeof model==='string' && model.length>0,'Invalid native model'); args.splice(modelIndex,2); }
assert(args[0] === '-p' && typeof args[1] === 'string' && (args.length === 2 || args.slice(2).join(' ') === '--mode json'), 'Unexpected Pi invocation');
const [header,...inlineBody] = args[1].split('\n');
const body=process.env.WORKFLOW_PROMPT_FILE ? (await readFile(process.env.WORKFLOW_PROMPT_FILE,'utf8')).split('\n') : inlineBody;
assert(Buffer.byteLength(body.join('\n'))<=2_000_000,'Native prompt exceeds private workflow bound');
const selection = /^@native:([^:]+):([\w-]+)$/.exec(header);
// Use the same relative-path validator as preparation (including dotted IDs).
if(selection) path(selection[1]);
const role = selection ? selection[2] : header;
const configuration = selection ? JSON.parse(await readFile(process.env.WORKFLOW_NATIVE_MANIFEST!,'utf8'))[selection[1]] : null;
assert(!selection || configuration, 'Unknown native invocation');
assert(/^[\w-]+$/.test(role) && body.join('\n').trim(), 'Invalid role or prompt');
const id = randomUUID(), dir = join(process.env.HOME!,'pi-sessions',id);
await mkdir(dir,{recursive:true,mode:0o700});
await copyFile(join(process.env.PI_CODING_AGENT_DIR!,'models.json'),join(dir,'models.json'));
const env: NodeJS.ProcessEnv = {HOME:dir,PI_CODING_AGENT_DIR:dir,WORKSPACE_AGENT_ROLE:'worker'};
for(const key of ['PATH','INFERENCE_BASE_URL','INFERENCE_API_KEY','CF_ACCESS_CLIENT_ID','CF_ACCESS_CLIENT_SECRET','WORKFLOW_MODEL','QRSPI_MODEL','WORKFLOW_MODEL_METADATA'])
  if(process.env[key]) env[key] = process.env[key];
await writeFile(join(dir,'identity.json'),JSON.stringify({schemaVersion:1,id,role,launcherPid:process.pid,tools:configuration?.tools ?? [],source:configuration?.source ?? null,parent:process.env.HOME}),{mode:0o600});
let cwd=dir;
if(configuration) {
  const snapshot=join(dir,'source');
  await mkdir(snapshot,{mode:0o700});
  for(const resource of configuration.resources) {
    const target=join(snapshot,resource.path);
    await mkdir(dirname(target),{recursive:true,mode:0o700});
    const content=await readFile(join(process.env.HOME!,resource.path),'utf8');
    assert((configuration.mutablePaths ?? []).includes(resource.path) || digest(content)===resource.digest,'Pinned resource changed before launch');
    await writeFile(target,content,{mode:0o600,flag:'wx'});
  }
  cwd=join(snapshot,configuration.cwd);
  await mkdir(cwd,{recursive:true,mode:0o700});
  // Explicit selection avoids ancestor context/skills and inherited project trust.
  configuration.snapshot=snapshot;
  configuration.editRoot=process.env.HOME;
  await writeFile(join(dir,'native-policy.json'),JSON.stringify(configuration),{mode:0o600});
  await writeFile(join(dir,'mcp.json'),JSON.stringify(configuration.mcp),{mode:0o600});
  env.WORKFLOW_NATIVE_POLICY=join(dir,'native-policy.json');
}
const native = join(dir,'session.jsonl');
const child = spawn(process.execPath,[fileURLToPath(new URL('pi-launch.ts',import.meta.url)),'--mode','json','--print','--session',native,...(model ? ['--model',model] : [])],{cwd,env,stdio:['pipe','pipe','pipe']});
let stdout='',stderr='',bytes=0;
for(const [stream,name] of [[child.stdout,'out'],[child.stderr,'err']] as const) stream.on('data',chunk=>{
  bytes+=chunk.length;
  if(bytes>2_000_000) child.kill('SIGTERM');
  else if(name==='out') stdout+=chunk; else stderr+=chunk;
});
// Legacy pi-text remains tool-less; native selection never grants shell or delegation.
child.stdin.end(`You are the graph-assigned ${role}, not an orchestrator. ${configuration ? 'Only operator-authorized tools are available. No delegation is authorized.' : 'No tools or delegation are authorized.'}\n${body.join('\n')}`);
const code = await new Promise<number|null>((ok,fail)=>{child.once('error',fail);child.once('close',ok);});
await writeFile(join(dir,'output.json'),JSON.stringify({stdout,stderr,code,truncated:bytes>2_000_000}),{mode:0o600});
assert(code===0 && bytes<=2_000_000,'Native Pi failed or output truncated');
const lines=(await readFile(native,'utf8')).split('\n');
const verification=verifyNative(lines);
const last=lines.filter(Boolean).map(line=>JSON.parse(line)).filter(row=>row.type==='message' && row.message?.role==='assistant').at(-1).message;
const result=last.content.filter((part:any)=>part.type==='text').map((part:any)=>part.text).join('\n');
const resultLimit=Number(process.env.WORKFLOW_RESULT_MAX_BYTES??8192);
assert(Number.isSafeInteger(resultLimit) && resultLimit>0 && resultLimit<=64000,'Invalid native result bound');
assert(Buffer.byteLength(result)<=resultLimit,'Native result exceeds private workflow bound');
console.log(JSON.stringify({schemaVersion:1,id,role,nativeVerified:true,verification,result,methodologyAcceptance:null}));
