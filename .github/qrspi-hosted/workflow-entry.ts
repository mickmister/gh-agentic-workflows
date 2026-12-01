import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import { assert } from './core.ts';
import { object, path, text, validateRequest, engine, digest, type Request } from './workflow-contract.ts';
const exec = promisify(execFile);
export type Binding = { repository: string; checkout: string; workspace: { handle: string; ref: string }; capabilities: string[] };
// Configuration is trusted operator authority, never supplied by graph inputs.
export async function prepare(request: Request, binding: Binding) {
  validateRequest(request);
  assert(process.platform === 'linux' && process.arch === 'x64', 'Unsupported platform: requires linux amd64');
  assert(request.workflow.repository === binding.repository && request.workspace.handle === binding.workspace.handle && request.workspace.ref === binding.workspace.ref, 'Workspace/source authority mismatch');
  assert(request.sources.length === 0, 'Additional source members are not implemented');
  assert(request.policy.capabilities.every(c => binding.capabilities.includes(c)), 'Capability not authorized by operator');
  const gitFile = async (name: string) => {
    path(name);
    const spec = `${request.workflow.commit}:${name}`;
    const { stdout: mode } = await exec('git',['ls-tree',request.workflow.commit,'--',name],{cwd:binding.checkout,maxBuffer:4096});
    assert(mode.startsWith('100644 blob ') || mode.startsWith('100755 blob '), 'Missing or nonregular pinned source');
    return (await exec('git',['show',spec],{cwd:binding.checkout,maxBuffer:1_000_000})).stdout;
  };
  const definition = await gitFile(request.workflow.path), graph = parse(definition, { maxAliasCount: 0 });
  object(graph,['schema_version','workflow','steps','x-portable']);
  assert(graph.schema_version === '1.0', 'Unsupported Spec Kit schema');
  object(graph.workflow,['id','name','version']); Object.values(graph.workflow).forEach(text);
  object(graph['x-portable'],['inputs','files']);
  assert(Array.isArray(graph['x-portable'].inputs) && graph['x-portable'].inputs.every((s: unknown) => typeof s === 'string'), 'Invalid declared inputs');
  assert(Object.keys(request.inputs).every(k => graph['x-portable'].inputs.includes(k)) && graph['x-portable'].inputs.every((k: string) => typeof request.inputs[k] === 'string'), 'Unknown or missing graph input');
  assert(Array.isArray(graph['x-portable'].files) && graph['x-portable'].files.length <= 16, 'Invalid graph files');
  const files: { path: string; content: string }[] = [];
  for(const name of graph['x-portable'].files) { path(name); assert(name.startsWith('fixtures/'), 'Only fixtures/ resources supported'); files.push({path:name,content:await gitFile(name)}); }
  assert(new Set(files.map(f => f.path)).size === files.length, 'Duplicate graph resource');
  assert(Array.isArray(graph.steps) && graph.steps.length > 0 && graph.steps.length <= 32, 'Invalid steps');
  const ids = new Set<string>();
  for(const step of graph.steps) {
    object(step,['id','type','adapter','file']); path(step.id); assert(!ids.has(step.id), 'Duplicate step'); ids.add(step.id);
    assert(step.type === 'capability' && step.adapter === 'node-test' && request.policy.capabilities.includes('execute-tests'), 'Unsupported or unauthorized adapter');
    path(step.file); assert(files.some(f => f.path === step.file), 'Test file not declared');
  }
  return { request, graph, files, definitionDigest:digest(definition), engine };
}
export async function executePrepared(prepared: Awaited<ReturnType<typeof prepare>>, root: string, signal?: AbortSignal) {
  const startedAt = new Date().toISOString(), started = Date.now();
  const {graph,files,request} = prepared;
  await mkdir(root,{recursive:true,mode:0o700}); await mkdir(join(root,'.specify'),{mode:0o700});
  for(const file of files) { await mkdir(dirname(join(root,file.path)),{recursive:true,mode:0o700}); await writeFile(join(root,file.path),file.content,{mode:0o600,flag:'wx'}); }
  await writeFile(join(root,'inputs.json'),JSON.stringify(request.inputs),{mode:0o600,flag:'wx'});
  // One registered capability adapter. Spec Kit, not this host, schedules every step.
  const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
  const yaml = stringify({schema_version:graph.schema_version,workflow:graph.workflow,steps:graph.steps.map((s: any) => ({id:s.id,type:'shell',strict:true,timeout:request.policy.timeoutSeconds,run:`${quote(process.execPath)} --test ${quote(s.file)}`}))});
  await writeFile(join(root,'workflow.yml'),yaml,{mode:0o600,flag:'wx'});
  const specify = resolve(fileURLToPath(new URL('../qrspi-spec-kit/.venv/bin/specify',import.meta.url)));
  const child = spawn(specify,['workflow','run',join(root,'workflow.yml'),'--json'],{cwd:root,env:{PATH:process.env.PATH,HOME:root,LANG:'C.UTF-8'},detached:true,stdio:['ignore','pipe','pipe']});
  let stdout = '', stderr = '', exceeded = false, stopped = false;
  let escalation: ReturnType<typeof setTimeout> | undefined;
  const kill = (sig: NodeJS.Signals) => { if(child.pid) try { process.kill(-child.pid,sig); } catch {} };
  const stop = () => { stopped = true; kill('SIGTERM'); escalation ??= setTimeout(() => kill('SIGKILL'),1000); };
  signal?.addEventListener('abort',stop,{once:true});
  const timer = setTimeout(stop,request.policy.timeoutSeconds*1000);
  for(const [stream,which] of [[child.stdout,'out'],[child.stderr,'err']] as const) stream.on('data', chunk => {
    if(Buffer.byteLength(stdout)+Buffer.byteLength(stderr)+chunk.length > 2_000_000) { exceeded = true; stop(); }
    else if(which === 'out') stdout += chunk; else stderr += chunk;
  });
  let code: number|null = null;
  try { if(signal?.aborted) stop(); code = await new Promise<number|null>((ok,fail) => { child.once('error',fail); child.once('close',ok); }); }
  finally { clearTimeout(timer); clearTimeout(escalation); signal?.removeEventListener('abort',stop); kill('SIGKILL'); }
  await writeFile(join(root,'engine-output.json'),JSON.stringify({stdout,stderr,code,exceeded,stopped}),{mode:0o600});
  let history: any = null;
  try { history = JSON.parse(stdout); } catch {}
  return { state: signal?.aborted ? 'canceled' as const : code === 0 && !exceeded && !stopped && history?.status === 'completed' ? 'completed' as const : 'failed' as const,
    startedAt, finishedAt:new Date().toISOString(), durationMs:Date.now()-started,
    engine, definitionDigest:prepared.definitionDigest, engineStatus:history?.status ?? null, exitCode:code,
    checks:graph.steps.map((s: any) => ({id:s.id,adapter:s.adapter,file:s.file})),
    evidence:{directory:root,engineOutput:'engine-output.json',nativeHistory:'.specify/workflows/runs',coverage:exceeded ? 'truncated: output limit exceeded' : 'engine output retained; no Pi sessions (command-only graph)',files:await readdir(root)},
    cleanup:{processGroupKillRequested:true,engineClosed:true,descendantSettlementVerified:false},methodologyAcceptance:null };
}
