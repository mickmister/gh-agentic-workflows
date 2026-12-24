import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {openSync,closeSync} from 'node:fs';
import {mkdir,readFile,writeFile,readdir,chmod,chown,lstat,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {Trace} from './telemetry.ts';
import {command} from '../../../packages/workflow-runtime/src/process.ts';
import {prepare,toolchain} from './bootstrap.ts';
import {NixActivities} from './nix-activities.ts';
import {Readiness} from './readiness.ts';

const buildMode=process.argv.includes('--prepare');
const directory=buildMode?'/opt/prepared-evidence':(process.env.RESULT_DIRECTORY??'/results');
const trace=new Trace(directory,'environment.container',{traceId:process.env.TRACE_ID,rootId:process.env.TRACE_ROOT,origin:Number(process.env.RUN_ORIGIN??Date.now())});
const controller=new AbortController();

for(const signal of ['SIGTERM','SIGINT'] as const)process.once(signal,()=>controller.abort(new Error(signal)));
const logs=join(directory,'commands'),readiness=new Readiness();
const exec=(argv:string[],extra:object={})=>command(argv,{directory:logs,signal:controller.signal,...extra});
const pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
let collector:ReturnType<typeof spawn>|undefined,collectorClosed:Promise<void>|undefined,collectorFd:number|undefined;
let error:unknown,result:any={schemaVersion:1,toolchain,mode:buildMode?'image-preparation':'run',modelSessionObserved:false,applicationQualification:false};
const activities:unknown[]=[];

trace.milestone('nodeEntry');

if(!buildMode)trace.interval('container.start-and-node-bootstrap',trace.origin,Date.now(),{'coverage':'container-start plus OS/Node bootstrap; not network-only'});

async function otel(){
  await mkdir(join(directory,'otel'),{recursive:true,mode:0o700});
  const config={extensions:{health_check:{endpoint:'127.0.0.1:13133'}},receivers:{otlp:{protocols:{http:{endpoint:'127.0.0.1:4318'}}}},
    exporters:{file:{path:join(directory,'otel','collector.jsonl'),flush_interval:'100ms'}},
    service:{extensions:['health_check'],pipelines:{traces:{receivers:['otlp'],exporters:['file']}}}};
  const configFile=join(directory,'collector.yaml');

  await writeFile(configFile,JSON.stringify(config),{mode:0o600});
  collectorFd=openSync(join(directory,'collector.log'),'w',0o600);
  collector=spawn('otelcol-contrib',['--config',configFile],{stdio:['ignore',collectorFd,collectorFd]});
  let launchError:unknown,closed=false;

  collectorClosed=new Promise(resolve=>{collector!.once('error',e=>{launchError=e;closed=true;resolve();});collector!.once('close',()=>{closed=true;resolve();});});

  for(let i=0;i<100;i++){
    controller.signal.throwIfAborted();

    if(closed)throw launchError??new Error('Collector exited before readiness');

    try{if((await fetch('http://127.0.0.1:13133/',{signal:AbortSignal.timeout(500)})).ok)break;}catch{}

    if(i===99)throw new Error('Collector health deadline');

    await pause(100);
  }

  const probe=trace.begin('otel.readiness.probe');

  probe.end();await trace.export('http://127.0.0.1:4318/v1/traces');

  for(let i=0;i<100;i++){
    const output=await readFile(join(directory,'otel','collector.jsonl'),'utf8').catch(()=>'');

    if(output.includes(probe.spanId)){trace.milestone('otelReady');

      return;}

    if(i===99)throw new Error('Collector did not persist readiness span');

    await pause(100);
  }
}

async function profile(name:string){
  return trace.measure(`environment.prepare.${name}`,async parent=>{
    const parser=new NixActivities(trace,parent);let failure:unknown;

    try{
      const out=await exec(['nix','--log-format','internal-json','-v','build',`path:/opt/benchmarks/environment/fixtures#${name}`,'--no-update-lock-file','--out-link',`/tmp/profile-${name}`,'--json'],{stderr:(text:string)=>parser.chunk(text)});
      const path=JSON.parse(out.stdout)[0].outputs.out;

      assert.match(path,/^\/nix\/store\/[a-z0-9]{32}-/);
      const info=JSON.parse((await exec(['nix','path-info','--json',path])).stdout);

      trace.milestone(`${name}Ready`);

      return {path,info};
    }catch(e){failure=e;

      throw e;}finally{activities.push({profile:name,...parser.finish(Boolean(failure))});}
  });
}

async function workload(){
  const name=process.env.BENCHMARK_WORKLOAD??'web',policy=process.env.BENCHMARK_POLICY??'lookahead';

  assert(['web','android'].includes(name));assert(['sequential','demand','lookahead'].includes(policy));
  const heavy=name==='web'?'browser':'android';
  const check=()=>readiness.ensure('check',()=>profile('check'));
  const loadHeavy=()=>readiness.ensure(heavy,()=>profile(heavy));

  const source=async()=>{
    result.heavyStateAtInspection=readiness.status()[heavy]?.state??'not-requested';
    await trace.measure('source.inspect',()=>exec(['node','--experimental-strip-types','/opt/benchmarks/environment/fixtures/source-probe.ts']));
    trace.milestone('sourceInspection');
  };

  if(policy==='sequential'){await check();await loadHeavy();await source();}
  else {if(policy==='lookahead')void loadHeavy();

    void check();await source();}

  const checked=await trace.measure('command.wait.check',()=>check());

  await trace.measure('command.ast-lint',()=>exec([`${checked.path}/bin/ast-grep`,'scan','--rule','/opt/benchmarks/environment/fixtures/web/no-var.yml','/opt/benchmarks/environment/fixtures/web/example.ts']));
  const tested=await exec([`${checked.path}/bin/node`,'--experimental-strip-types','--input-type=module','-e',"import assert from 'node:assert/strict'; import {answer} from '/opt/benchmarks/environment/fixtures/web/example.ts'; assert.equal(answer,42)"]);

  assert.equal(tested.code,0);trace.milestone('firstCheck');
  const ready=await trace.measure(`command.wait.${heavy}`,()=>loadHeavy());

  await trace.measure(`command.${heavy}`,async()=>{
    if(name==='web'){
      const server=createServer((_q,r)=>r.end('<html><body><script>document.body.dataset.ready="browser-ready"</script></body></html>'));

      await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));

      try{const port=(server.address() as any).port;const out=await exec([`${ready.path}/bin/chromium`,'--headless','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--dump-dom',`http://127.0.0.1:${port}`],{seconds:90});

        assert.match(out.stdout,/data-ready="browser-ready"/);}
      finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
    }else{
      const jar=`${ready.path}/libexec/android-sdk/platforms/android-35/android.jar`;

      await mkdir('/tmp/android-probe',{recursive:true});
      await exec([`${ready.path}/bin/javac`,'-classpath',jar,'-d','/tmp/android-probe','/opt/benchmarks/environment/fixtures/android/ProbeActivity.java']);
      assert((await readFile('/tmp/android-probe/benchmark/ProbeActivity.class')).length>0);
    }
  });trace.milestone('heavyCheck');

  if(process.env.DOCKER_HOST){
    const ready=await trace.measure('command.wait.docker',()=>readiness.ensure('docker',()=>profile('docker')));

    await trace.measure('docker.daemon.readiness',async()=>{
      for(let i=0;i<60;i++){
        try{result.dockerVersion=JSON.parse((await exec([`${ready.path}/bin/docker`,'version','--format','{{json .}}'],{seconds:5})).stdout);break;}
        catch(e){controller.signal.throwIfAborted();

          if(i===59)throw e;

          await pause(500);}
      }

      result.composeVersion=(await exec([`${ready.path}/bin/docker-compose`,'version','--short'])).stdout.trim();
    });trace.milestone('dockerReady');
    await trace.measure('docker.build-and-run',async()=>{
      const context='/tmp/docker-probe',tag=`portable-probe-${trace.rootId}:test`;

      await mkdir(context,{recursive:true});await writeFile(join(context,'probe.txt'),'docker-development-ready\n');
      await writeFile(join(context,'Dockerfile'),`FROM ${toolchain.dockerProbeBase}\nCOPY probe.txt /probe.txt\nCMD ["cat", "/probe.txt"]\n`);

      try{
        await exec([`${ready.path}/bin/docker`,'build','--tag',tag,context]);
        const output=await exec([`${ready.path}/bin/docker`,'run','--rm','--label',`portable-run=${trace.rootId}`,tag]);

        assert.equal(output.stdout.trim(),'docker-development-ready');
      }finally{await command([`${ready.path}/bin/docker`,'image','rm',tag],{directory:logs,seconds:30});}
    });trace.milestone('dockerCheck');result.dockerDaemonObserved=true;
  }

  result={...result,workload:name,policy,profiles:{check:checked,heavy:ready},readiness:readiness.status()};
}

try{
  await prepare(trace,controller.signal);
  await trace.measure('otel.start-and-verify',otel);trace.milestone('agentNixOtelReady');

  if(!buildMode)await workload();

  result.status='passed';
}catch(e){error=e;result.status='failed';result.failure=String(e);controller.abort(e);}
finally{
  await readiness.settled();
  trace.milestone('requiredWorkComplete');

  try{trace.save();

    if(collector)await trace.export('http://127.0.0.1:4318/v1/traces');}catch(e){error??=e;result.status='failed';result.failure=String(e);}

  if(collector){collector.kill('SIGTERM');const timer=setTimeout(()=>collector?.kill('SIGKILL'),5000);

    await collectorClosed;clearTimeout(timer);}

  if(collectorFd!==undefined)closeSync(collectorFd);

  result={...result,milestones:trace.milestones,nixActivities:activities,coverage:{transferTiming:'client-observed',transferredBytes:null,modelSession:false,dockerDaemon:Boolean(result.dockerDaemonObserved),registryPull:false}};
  await writeFile(join(directory,'result.json'),JSON.stringify(result,null,2),{mode:0o600});trace.save();

  if(buildMode&&!error){
    for(const path of ['/tmp/nix.archive','/tmp/collector.archive','/tmp/uv.archive','/tmp/nix-2.34.9-x86_64-linux','/tmp/uv-x86_64-unknown-linux-gnu','/root/.npm','/root/.cache/uv'])await rm(path,{recursive:true,force:true});
  }

  if(!buildMode){
    const uid=Number(process.env.RESULT_UID),gid=Number(process.env.RESULT_GID);

    if(Number.isInteger(uid)&&uid>=0&&Number.isInteger(gid)&&gid>=0){
      const own=async(path:string)=>{const info=await lstat(path);

        if(info.isDirectory()){for(const child of await readdir(path))await own(join(path,child));}

        if(!info.isSymbolicLink()){await chmod(path,info.isDirectory()?0o700:0o600);await chown(path,uid,gid);}};

      await own(directory);
    }
  }
}

console.log(JSON.stringify({status:result.status,milestones:trace.milestones,workload:result.workload,modelSessionObserved:false,...(error?{failure:String(error)}:{})}));

if(error)process.exitCode=1;
