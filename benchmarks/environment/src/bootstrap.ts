import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir,readdir,symlink,access} from 'node:fs/promises';
import {join} from 'node:path';
import {command} from '../../../packages/workflow-runtime/src/process.ts';
import type {Trace} from './telemetry.ts';

export const toolchain=JSON.parse(await readFile(new URL('../toolchain.json',import.meta.url),'utf8'));
process.env.NIX_CONFIG=['experimental-features = nix-command flakes','accept-flake-config = false','require-sigs = true','build-users-group =','sandbox = false'].join('\n');
export const installed=async(path:string)=>access(path).then(()=>true,()=>false);

export async function prepare(trace:Trace,signal:AbortSignal){
  const logs=join(trace.directory,'commands');
  const exec=(argv:string[],input?:string)=>command(argv,{directory:logs,signal,input});

  async function archive(name:'nix'|'collector'|'uv'){
    const pin=toolchain[name],path=`/tmp/${name}.archive`;

    await trace.measure(`${name}.download`,async()=>{
      await exec(['curl','--fail','--location','--retry','2',pin.url,'--output',path]);
      assert.equal(createHash('sha256').update(await readFile(path)).digest('hex'),pin.sha256,`${name} archive checksum`);
    });

    return path;
  }

  const nix=trace.measure('nix.setup',async()=>{
    if(!await installed('/usr/local/bin/nix')){
      const file=await archive('nix');

      await exec(['tar','-xJf',file,'-C','/tmp']);
      const unpack=`/tmp/nix-${toolchain.nix.version}-x86_64-linux`;

      await mkdir('/nix',{recursive:true});await exec(['cp','-a',`${unpack}/store`,'/nix/']);
      const name=(await readdir('/nix/store')).find(p=>p.endsWith(`-nix-${toolchain.nix.version}`));

      assert(name,'Nix binary closure missing');
      const bin=`/nix/store/${name}/bin`;

      await exec([`${bin}/nix-store`,'--load-db'],await readFile(`${unpack}/.reginfo`,'utf8'));
      await symlink(`${bin}/nix`,'/usr/local/bin/nix');await symlink(`${bin}/nix-store`,'/usr/local/bin/nix-store');
    }

    assert.equal((await exec(['nix','--version'])).stdout.trim(),`nix (Nix) ${toolchain.nix.version}`);
    trace.milestone('nixReady');
  });
  const collector=trace.measure('otel.setup',async()=>{
    if(!await installed('/usr/local/bin/otelcol-contrib'))await exec(['tar','-xzf',await archive('collector'),'-C','/usr/local/bin','otelcol-contrib']);

    assert.equal((await exec(['otelcol-contrib','--version'])).stdout.trim(),`otelcol-contrib version ${toolchain.collector.reportedVersion}`);
  });
  const agent=trace.measure('agent.runtime.setup',async()=>{
    if(!await installed('/usr/local/bin/uv')){
      await exec(['tar','-xzf',await archive('uv'),'-C','/tmp']);await exec(['install','/tmp/uv-x86_64-unknown-linux-gnu/uv','/usr/local/bin/uv']);
    }

    if(!await installed('/opt/benchmarks/environment/agent/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js'))
      await exec(['pnpm','--dir','/opt/benchmarks/environment/agent','install','--frozen-lockfile','--ignore-scripts']);

    await exec(['uv','sync','--frozen','--no-dev','--directory','/opt/spec-kit','--python','/usr/bin/python3']);
    const pi=await exec(['node','/opt/benchmarks/environment/agent/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js','--version']);

    assert.equal(pi.stdout.trim(),toolchain.pi);
    await mkdir('/tmp/benchmark-engine/.specify',{recursive:true});
    const smoke=await command(['/opt/spec-kit/.venv/bin/specify','workflow','run','/opt/benchmarks/environment/fixtures/smoke.yml','--json'],{directory:logs,cwd:'/tmp/benchmark-engine',signal});

    assert.equal(JSON.parse(smoke.stdout).status,'completed');
    trace.milestone('agentRuntimeReady');
  });
  const outcomes=await Promise.allSettled([nix,collector,agent]);
  const failed=outcomes.find(o=>o.status==='rejected');

  if(failed?.status==='rejected')throw failed.reason;

  await writeFile('/opt/benchmarks/environment/installed.json',JSON.stringify({toolchain,mode:'single-user-root',sandbox:false}),{mode:0o600});
}
