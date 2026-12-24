import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import { configurePi } from './pi.ts';
import { assert } from "./validation.ts";
import { object, path, text, validateRequest, engine, digest, type Request } from './execution-contract.ts';
import { nativeConfiguration, repositorySkillResource, type NativeAuthority } from './workflow-native.ts';
import { authorizeNativeGraph } from './workflow-native-graph.ts';

const exec = promisify(execFile);

export type Binding = { repository: string; checkout: string; workspace: { handle: string; ref: string }; capabilities: string[]; native?: NativeAuthority };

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

  object(graph,['schema_version','workflow','steps','x-portable','inputs'],['schema_version','workflow','steps','x-portable']);
  assert(graph.schema_version === '1.0', 'Unsupported Spec Kit schema');
  object(graph.workflow,['id','name','version','model'],['id','name','version']); Object.values(graph.workflow).forEach(text);
  object(graph['x-portable'],['inputs','files','native'],['inputs','files']);
  assert(Array.isArray(graph['x-portable'].inputs) && graph['x-portable'].inputs.every((s: unknown) => typeof s === 'string'), 'Invalid declared inputs');
  assert(Object.keys(request.inputs).every(k => graph['x-portable'].inputs.includes(k)) && graph['x-portable'].inputs.every((k: string) => typeof request.inputs[k] === 'string'), 'Unknown or missing graph input');
  assert(Array.isArray(graph['x-portable'].files) && graph['x-portable'].files.length <= 16, 'Invalid graph files');
  const files: { path: string; content: string }[] = [];
  // Resources share the execution root with host artifacts. Reserve whole
  // top-level namespaces, including directory prefixes, before any writes.
  const reserved = new Set(['.specify','inputs.json','native-config.json','workflow.yml','pi','pi-entry','pi-sessions','engine-output.json','capability-entry']);

  for(const name of graph['x-portable'].files) {
    path(name);
    assert(!reserved.has(name.split('/')[0]), 'Graph resource conflicts with reserved execution path: '+name);
    files.push({path:name,content:await gitFile(name)});
  }

  assert(new Set(files.map(f => f.path)).size === files.length, 'Duplicate graph resource');

  // Default repository skills are admitted from the exact reviewed Git tree,
  // not the working checkout. Supporting files need no manual enumeration.
  if(graph['x-portable'].native || /"pi-native"/.test(JSON.stringify(graph.steps))) {
    const { stdout } = await exec('git',['ls-tree','-r','--name-only',request.workflow.commit],{cwd:binding.checkout,maxBuffer:Infinity});

    for(const name of stdout.split('\n').filter(name=>repositorySkillResource(name))) {
      if(!files.some(f=>f.path===name)) files.push({path:name,content:await gitFile(name)});
    }
  }

  assert(Array.isArray(graph.steps) && graph.steps.length > 0 && graph.steps.length <= 32, 'Invalid steps');

  if(graph['x-portable'].native) {
    authorizeNativeGraph(graph,files,request.policy.capabilities,binding.native);
    assert(graph.inputs && typeof graph.inputs==='object' && !Array.isArray(graph.inputs), 'Native graph inputs must be declared');
    assert(Object.keys(graph.inputs).length === graph['x-portable'].inputs.length && Object.keys(graph.inputs).every(k=>graph['x-portable'].inputs.includes(k)), 'Native input declaration mismatch');

    for(const [name,input] of Object.entries(graph.inputs)) {
      assert(/^[A-Za-z_][\w-]*$/.test(name),'Invalid native input name');
      object(input,['type','default','description'],['type']);
      assert((input as any).type==='string','Only string native inputs supported');
    }

    return {request,graph,files,definitionDigest:digest(definition),engine,nativeAuthority:binding.native};
  }

  const ids = new Set<string>();
  // Capability registry, not graph or role IDs. Each adapter validates its own
  // resources/permission; scheduling and fanout remain in Spec Kit.
  const adapters = {
    'node-test': (step: any) => {
      object(step,['id','type','adapter','file']);
      assert(request.policy.capabilities.includes('execute-tests'), 'Unauthorized node-test adapter');
    },
    'pi-native': (step: any) => {
      object(step,['id','type','adapter','role','file','cwd','config','mcp'],['id','type','adapter','role','file','cwd','config']);
      assert(request.policy.capabilities.includes('pi-native'), 'Unauthorized pi-native adapter');
      text(step.role); assert(/^[\w-]+$/.test(step.role) || step.role === '{{ item }}', 'Invalid graph-authored role');
      nativeConfiguration(step,files,binding.native);
    },
    'pi-text': (step: any) => {
      object(step,['id','type','adapter','role','file']);
      assert(request.policy.capabilities.includes('pi-text'), 'Unauthorized pi-text adapter');
      text(step.role); assert(/^[\w-]+$/.test(step.role) || step.role === '{{ item }}', 'Invalid graph-authored role');
    }
  };

  const validateStep = (step: any, nested = false) => {
    assert(step && typeof step === 'object', 'Invalid step');
    path(step.id); assert(!ids.has(step.id), 'Duplicate step'); ids.add(step.id);

    if(step.type === 'fan-out') {
      object(step,['id','type','items','max_concurrency','step']);
      assert(!nested && Number.isInteger(step.max_concurrency) && step.max_concurrency >= 1 && step.max_concurrency <= 4, 'Invalid fanout');
      let items = step.items;

      if(typeof items === 'string') {
        const match = /^{{ inputs\.([\w-]+) \| from_json }}$/.exec(items);

        assert(match && graph['x-portable'].inputs.includes(match[1]), 'Unsupported fanout input expression');
        items = JSON.parse(request.inputs[match[1]] as string);
      }

      assert(Array.isArray(items) && items.length > 0 && items.length <= 16 && items.every(i => typeof i === 'string' && /^[\w-]+$/.test(i)), 'Invalid fanout roles');
      validateStep(step.step,true);
    } else {
      assert(step.type === 'capability' && typeof step.adapter === 'string' && Object.hasOwn(adapters,step.adapter), 'Unsupported adapter');
      adapters[step.adapter as keyof typeof adapters](step);
      path(step.file); assert(files.some(f=>f.path===step.file), 'Capability resource not declared');
      assert(nested || step.role !== '{{ item }}', 'Item role requires fanout');
    }
  };

  graph.steps.forEach((step: any) => validateStep(step));

  return { request, graph, files, definitionDigest:digest(definition), engine, nativeAuthority:binding.native };
}

export async function executePrepared(prepared: Omit<Awaited<ReturnType<typeof prepare>>, 'nativeAuthority'> & {nativeAuthority?:NativeAuthority}, root: string, signal?: AbortSignal) {
  const startedAt = new Date().toISOString(), started = Date.now();
  const {graph,files,request} = prepared;

  await mkdir(root,{recursive:true,mode:0o700}); await mkdir(join(root,'.specify'),{mode:0o700});

  for(const file of files) { await mkdir(dirname(join(root,file.path)),{recursive:true,mode:0o700}); await writeFile(join(root,file.path),file.content,{mode:0o600,flag:'wx'}); }

  await writeFile(join(root,'inputs.json'),JSON.stringify(request.inputs),{mode:0o600,flag:'wx'});
  const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
  const isNative = Boolean(graph['x-portable']?.native);
  const hasPi = isNative ? Object.keys(graph['x-portable'].native).length > 0 : /"pi-(text|native)"/.test(JSON.stringify(graph.steps));
  const native: Record<string,unknown> = Object.create(null);

  const collect=(s:any):void=>{ if(s.type==='fan-out') collect(s.step); else if(s.adapter==='pi-native') native[s.id]={...nativeConfiguration(s,files,prepared.nativeAuthority),source:request.workflow}; };

  if(isNative) Object.assign(native, Object.fromEntries(Object.entries(authorizeNativeGraph(graph,files,request.policy.capabilities,prepared.nativeAuthority)).map(([id,config])=>[id,{...(config as object),source:request.workflow}])));
  else graph.steps.forEach(collect);

  const mutablePaths=[...new Set(Object.values(native).flatMap((c:any)=>c.writable ?? []))];

  for(const config of Object.values(native) as any[]) {
    assert(!config.immutableSkills.some((name:string)=>mutablePaths.includes(name)), 'Source edits cannot change native skill resources');
    config.mutablePaths=mutablePaths;
  }

  await writeFile(join(root,'native-config.json'),JSON.stringify(native),{mode:0o600,flag:'wx'});
  const env: NodeJS.ProcessEnv = {PATH:process.env.PATH,HOME:root,LANG:'C.UTF-8'};
  const capability = join(root,'capability-entry');

  await writeFile(capability, '#!/bin/sh\n[ "$1" = test ] || exit 1\nshift\nexec env -i PATH='+quote(process.env.PATH ?? '')+' HOME='+quote(root)+' LANG=C.UTF-8 '+quote(process.execPath)+' --test "$@"\n',{mode:0o700,flag:'wx'});
  env.WORKFLOW_CAPABILITY=capability;

  if(hasPi) {
    await configurePi(root,{setEnvironment:false});
    env.PI_CODING_AGENT_DIR = join(root,'pi');
    env.WORKFLOW_NATIVE_MANIFEST = join(root,'native-config.json');
    for(const key of ['INFERENCE_BASE_URL','INFERENCE_API_KEY','CF_ACCESS_CLIENT_ID','CF_ACCESS_CLIENT_SECRET','WORKFLOW_MODEL','WORKFLOW_MODEL_METADATA'])
      if(process.env[key]) env[key] = process.env[key];
    const launcher = join(root,'pi-entry');

    await writeFile(launcher, '#!/bin/sh\nexec '+quote(process.execPath)+' --experimental-strip-types '+quote(fileURLToPath(new URL('./workflow-pi.ts',import.meta.url)))+' "$@"\n',{mode:0o700,flag:'wx'});
    env.SPECKIT_INTEGRATION_PI_EXECUTABLE = launcher;
  }

  const compile = (s: any): any => {
    if(s.type === 'fan-out') return {...s,step:compile(s.step)};

    if(s.adapter === 'pi-native' || s.adapter === 'pi-text') return {id:s.id,type:'prompt',integration:'pi',prompt:(s.adapter==='pi-native'?'@native:'+s.id+':':'')+s.role+'\n'+files.find(f=>f.path===s.file)!.content,
      capture:true,capture_max_bytes:16384,timeout:request.policy.timeoutSeconds};

    // Command code never receives the engine's inference credentials.
    return {id:s.id,type:'shell',strict:true,timeout:request.policy.timeoutSeconds,
      run:'env -i PATH='+quote(process.env.PATH ?? '')+' HOME='+quote(root)+' LANG=C.UTF-8 '+quote(process.execPath)+' --test '+quote(s.file)};
  };

  const yaml = isNative ? stringify(graph) : stringify({schema_version:graph.schema_version,workflow:graph.workflow,
    inputs:Object.fromEntries(Object.entries(request.inputs).map(([k,v])=>[k,{type:'string',default:v}])),steps:graph.steps.map(compile)});

  await writeFile(join(root,'workflow.yml'),yaml,{mode:0o600,flag:'wx'});
  const specify = resolve(fileURLToPath(new URL('../../../toolchains/spec-kit/.venv/bin/specify',import.meta.url)));
  const child = spawn(specify,['workflow','run',join(root,'workflow.yml'),'--json',...(isNative ? Object.entries(request.inputs).flatMap(([key,value])=>['--input',key+'='+value]) : [])],{cwd:root,env,detached:true,stdio:['ignore','pipe','pipe']});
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

  try { if(signal?.aborted) stop();

    code = await new Promise<number|null>((ok,fail) => { child.once('error',fail); child.once('close',ok); }); }
  finally { clearTimeout(timer); clearTimeout(escalation); signal?.removeEventListener('abort',stop); kill('SIGKILL'); }

  // Spec Kit capture starts Pi hooks in separate sessions. The engine group
  // alone cannot settle those hooks. Verify live ownership before signaling;
  // never trust a stale PID from evidence or prune unrelated process groups.
  if(hasPi) {
    const owned: {pid:number; start:string}[] = [];

    for(const id of await readdir(join(root,'pi-sessions')).catch(()=>[])) {
      try {
        const identity = JSON.parse(await readFile(join(root,'pi-sessions',id,'identity.json'),'utf8'));
        const pid = identity.launcherPid;

        if(!Number.isSafeInteger(pid) || pid <= 1) continue;

        const [environment,command,stat] = await Promise.all([
          readFile('/proc/'+pid+'/environ','utf8'),readFile('/proc/'+pid+'/cmdline','utf8'),readFile('/proc/'+pid+'/stat','utf8')]);
        const fields = stat.slice(stat.lastIndexOf(')')+2).split(' ');

        if(environment.split('\0').includes('HOME='+root) && command.split('\0').includes(fileURLToPath(new URL('./workflow-pi.ts',import.meta.url))) && Number(fields[2]) === pid) {
          owned.push({pid,start:fields[19]});

          try { process.kill(-pid,'SIGTERM'); } catch {}
        }
      } catch(error: any) { if(error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error; }
    }

    if(owned.length) {
      await new Promise(ok=>setTimeout(ok,1000));

      for(const {pid,start} of owned) try {
        const stat = await readFile('/proc/'+pid+'/stat','utf8');
        const fields = stat.slice(stat.lastIndexOf(')')+2).split(' ');

        if(fields[19] === start && Number(fields[2]) === pid) process.kill(-pid,'SIGKILL');
      } catch {}
    }
  }

  await writeFile(join(root,'engine-output.json'),JSON.stringify({stdout,stderr,code,exceeded,stopped,interruption:signal?.aborted ? signal.reason ?? 'aborted' : null}),{mode:0o600});
  let history: any = null;

  try { history = JSON.parse(stdout); } catch {}

  return { state: signal?.aborted ? 'canceled' as const : code === 0 && !exceeded && !stopped && history?.status === 'completed' ? 'completed' as const : 'failed' as const,
    startedAt, finishedAt:new Date().toISOString(), durationMs:Date.now()-started,
    engine, definitionDigest:prepared.definitionDigest, engineStatus:history?.status ?? null, exitCode:code,
    checks:graph.steps.map((s: any) => ({id:s.id,adapter:s.adapter,file:s.file})),
    evidence:{directory:root,engineOutput:'engine-output.json',nativeHistory:'.specify/workflows/runs',coverage:exceeded ? 'truncated: output limit exceeded' : hasPi ? 'engine output retained; private Pi sessions under pi-sessions; no methodology acceptance inferred' : 'engine output retained; no Pi sessions (command-only graph)',files:await readdir(root)},
    cleanup:{processGroupKillRequested:true,engineClosed:true,descendantSettlementVerified:false},methodologyAcceptance:null };
}
