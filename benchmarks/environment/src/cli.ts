import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile,readdir,lstat} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {randomUUID,createHash} from 'node:crypto';
import {command} from '../../../packages/workflow-runtime/src/process.ts';
import {Trace} from './telemetry.ts';
import {inspectComparison} from './analysis.ts';
import {cleanupAll} from './lifecycle.ts';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const {positionals,values}=parseArgs({allowPositionals:true,options:{output:{type:'string'},workload:{type:'string',default:'web'},policy:{type:'string',default:'lookahead'},runs:{type:'string',default:'1'},variant:{type:'string'},seconds:{type:'string',default:'3600'},docker:{type:'string',default:'none'}}});
const mode=positionals[0];

assert(['build','compare','inspect'].includes(mode),'Use build|compare|inspect --output PRIVATE_DIRECTORY [--variant runtime-install|prepared-core] [--workload web|android] [--policy lookahead|demand|sequential] [--runs N] [--docker none|host|dind]');
assert(values.output,'Explicit private --output directory required');
const output=resolve(values.output);

assert(!output.includes(','),'Docker mount path must not contain commas');

if(mode==='inspect'){
  const inspection=await inspectComparison(output);

  await writeFile(join(output,'inspection.json'),JSON.stringify(inspection,null,2),{mode:0o600});
  console.log(JSON.stringify(inspection,null,2));process.exit(0);
}

await mkdir(dirname(output),{recursive:true,mode:0o700});
await mkdir(output,{mode:0o700}); // Exclusive run directory: never overwrite retained evidence.
const trace=new Trace(output,'environment.host');
const controller=new AbortController();

for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>controller.abort(new Error(signal)));
assert(Number.isInteger(Number(values.seconds))&&Number(values.seconds)>0&&Number(values.seconds)<=14400,'Invalid deadline');
const exec=(argv:string[],signal:AbortSignal|null=controller.signal)=>command(argv,{directory:join(output,'commands'),signal:signal??undefined,seconds:Number(values.seconds)});

assert(['none','host','dind'].includes(values.docker!),'Docker mode must be none|host|dind');
const variants=values.variant?[values.variant]:['runtime-install','prepared-core'];

assert(variants.every(v=>['runtime-install','prepared-core'].includes(v)));
const lock=JSON.parse(await readFile(join(root,'benchmarks/environment/toolchain.json'),'utf8'));
const sourceDigest=createHash('sha256');

const hashSource=async(path:string)=>{const info=await lstat(join(root,path));

  assert(!info.isSymbolicLink(),'Source symlinks unsupported');

  if(info.isDirectory()){for(const name of (await readdir(join(root,path))).sort())if(!['.state','node_modules'].includes(name))await hashSource(join(path,name));}
  else{sourceDigest.update(path);sourceDigest.update(await readFile(join(root,path)));}};

for(const path of ['benchmarks/environment/src','benchmarks/environment/fixtures','benchmarks/environment/docker','benchmarks/environment/agent/package.json','benchmarks/environment/agent/pnpm-lock.yaml','benchmarks/environment/toolchain.json'])await hashSource(path);
for(const file of ['toolchains/spec-kit/pyproject.toml','toolchains/spec-kit/uv.lock'])sourceDigest.update(await readFile(join(root,file)));
const sourceHash=sourceDigest.digest('hex');
const images=Object.fromEntries(variants.map(v=>[v,`portable-nix-benchmark:${sourceHash.slice(0,12)}-${v}`]));

try{
  const host=JSON.parse((await exec(['docker','info','--format','{{json .}}'])).stdout);

  await writeFile(join(output,'host.json'),JSON.stringify({architecture:host.Architecture,os:host.OperatingSystem,kernel:host.KernelVersion,docker:host.ServerVersion,cpu:host.NCPU,memoryBytes:host.MemTotal,platform:lock.platform,sourceHash,images},null,2),{mode:0o600});

  if(mode==='build'){
    const builds=[];

    for(const variant of variants){
      const started=Date.now();

      await trace.measure(`image.build.${variant}`,()=>exec(['docker','build','--platform',lock.platform,'--target',variant,'--file',join(root,'benchmarks/environment/docker/Dockerfile'),'--tag',images[variant],root]));
      const info=JSON.parse((await exec(['docker','image','inspect',images[variant]])).stdout)[0];

      builds.push({variant,image:images[variant],id:info.Id,sizeBytes:info.Size,elapsedMs:Date.now()-started,buildCache:'enabled-not-assumed-cold'});
    }

    await writeFile(join(output,'builds.json'),JSON.stringify(builds,null,2),{mode:0o600});console.log(JSON.stringify({builds,output},null,2));
  }else{
    assert(['web','android'].includes(values.workload!));assert(['sequential','demand','lookahead'].includes(values.policy!));
    const runs=Number(values.runs);

    assert(Number.isInteger(runs)&&runs>=1&&runs<=20);
    const results=[];

    for(let trial=0;trial<runs;trial++)for(const variant of trial%2?[...variants].reverse():variants){
      controller.signal.throwIfAborted();
      const id=randomUUID(),name=`portable-nix-${id}`,directory=join(output,`${trial}-${variant}`);

      await mkdir(directory,{mode:0o700});
      const inspect=await trace.measure('image.inspect',()=>exec(['docker','image','inspect',images[variant]]));
      const image=JSON.parse(inspect.stdout)[0];const origin=Date.now();
      const span=trace.begin('container.run',{'image.id':image.Id,'variant':variant});let error:unknown;
       const network=`${name}-network`,daemon=`${name}-daemon`,dockerArgs:string[]=[];

       const removeContainer=async(n:string)=>{
         const failures=await cleanupAll(['stop','rm'].map(operation=>async()=>{
           const argv=operation==='stop'?['docker','stop','--time','10',n]:['docker','rm','--force',n];

           await exec(argv,null).catch(e=>{if(!String(e).includes('No such container'))throw e;});
         }));

         if(failures.length)throw new AggregateError(failures,`Cleanup failed: ${n}`);
      };

      let networkCreated=false;

      try{
        if(values.docker==='host')dockerArgs.push('--mount','type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock','--env','DOCKER_HOST=unix:///var/run/docker.sock');

        if(values.docker==='dind'){
          await exec(['docker','network','create',network]);networkCreated=true;
          await trace.measure('docker.service.pull',()=>exec(['docker','pull','--platform',lock.platform,lock.dockerService]));
          await trace.measure('docker.service.start',()=>exec(['docker','run','--rm','--init','--detach','--privileged','--name',daemon,'--network',network,'--network-alias','docker',
            '--env','DOCKER_TLS_CERTDIR=',lock.dockerService,'--tls=false','--storage-driver=vfs']));
          dockerArgs.push('--network',network,'--env','DOCKER_HOST=tcp://docker:2375');
        }

        await exec(['docker','run','--rm','--init','--pull=never','--platform',lock.platform,'--name',name,'--cpus','2','--memory','6g',
          ...dockerArgs,
          '--mount',`type=bind,src=${directory},dst=/results`,
          '--env',`TRACE_ID=${trace.traceId}`,'--env',`TRACE_ROOT=${span.spanId}`,'--env',`RUN_ORIGIN=${origin}`,
          '--env',`RESULT_UID=${process.getuid!()}`,'--env',`RESULT_GID=${process.getgid!()}`,
          '--env',`BENCHMARK_WORKLOAD=${values.workload}`,'--env',`BENCHMARK_POLICY=${values.policy}`,image.Id]);
      }catch(e){error=e;}
      finally{
        // Only this UUID-owned container; never prune a shared daemon or volume.
         const cleanupErrors=await cleanupAll([
           ()=>removeContainer(name),
           ...(networkCreated?[()=>removeContainer(daemon),()=>exec(['docker','network','rm',network],null)]:[]),
         ]);

         if(cleanupErrors.length)error=new AggregateError([...(error?[error]:[]),...cleanupErrors],'Run or owned-resource cleanup failed');

        span.end(error);trace.save();
      }

      const result=await readFile(join(directory,'result.json'),'utf8').then(JSON.parse).catch(()=>({status:'failed',failure:'No completed container result'}));

      results.push({trial,variant,imageId:image.Id,imagePresent:true,nixStore:'fresh-container-bootstrap-paths-only',registryPullMeasured:false,
        elapsedMs:Date.now()-origin,...result,evidence:directory});
      await writeFile(join(output,'comparison.json'),JSON.stringify({schemaVersion:1,sourceHash,results,winner:null,limitations:['Local images already present; registry pull not measured','Agent CLI + native Spec Kit readiness only; no inference/model session','Local single-user Nix without sandbox; not signed-cache qualification','Android probe is SDK/JDK compilation, not a project APK or device test']},null,2),{mode:0o600});

      if(error)throw error;
    }

    console.log(JSON.stringify({output,results:results.map(r=>({variant:r.variant,status:r.status,milestones:r.milestones})),winner:null},null,2));
  }
}catch(e){await writeFile(join(output,'failure.json'),JSON.stringify({error:String(e)},null,2),{mode:0o600});console.error(`Benchmark failed; private diagnostics: ${output}`);process.exitCode=1;}
finally{trace.save();}
