import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,mkdir,writeFile,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {Readiness} from '../src/readiness.ts';
import {Trace} from '../src/telemetry.ts';
import {NixActivities} from '../src/nix-activities.ts';
import {command} from '../../../packages/workflow-runtime/src/process.ts';
import {cleanupAll} from '../src/lifecycle.ts';
import {fileURLToPath} from 'node:url';

test('shared preparation survives one cancelled waiter, gates commands and retains real failures',async()=>{
  const readiness=new Readiness();let starts=0,release!:(v:string)=>void;

  const prepare=()=>{starts++;

    return new Promise<string>(resolve=>{release=resolve;});};

  const first=readiness.ensure('browser',prepare);

  await Promise.resolve();
  const abort=new AbortController();const waiting=readiness.wait('browser',prepare,abort.signal);

  assert.equal(readiness.status().browser.state,'preparing');abort.abort(new Error('Only this waiter cancelled'));
  await assert.rejects(waiting,/Only this waiter/);assert.equal(starts,1);
  release('profile-exact-pin');assert.equal(await first,'profile-exact-pin');assert.equal(readiness.status().browser.state,'ready');
  assert.equal(await readiness.ensure('browser',prepare),'profile-exact-pin');assert.equal(starts,1);
  await assert.rejects(readiness.ensure('android',async()=>{throw new Error('Native build failed');}),/Native build failed/);
  assert.equal(readiness.status().android.state,'failed');assert.equal(readiness.status().browser.state,'ready');
});

test('chunked Nix activity preserves overlapping spans and detects missing stops and malformed data',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'runner-activities-'));

  try{
    const trace=new Trace(dir,'test'),parent=trace.begin('nix.build'),parser=new NixActivities(trace,parent.spanId);
    const rows=[{action:'start',id:1,type:108,parent:0},{action:'start',id:2,type:101,parent:1},{action:'start',id:3,type:101,parent:1},
      {action:'stop',id:2},{action:'stop',id:1}].map(x=>'@nix '+JSON.stringify(x)+'\n').join('');

    for(let i=0;i<rows.length;i+=7)parser.chunk(rows.slice(i,i+7));
    parser.chunk('@nix {broken}\n@nix {"action":"future"}\n');
    const counts=parser.finish(true);

    parent.end(new Error('failed'));
    assert.equal(counts.transfers,2);assert.equal(counts.substitutions,1);assert.equal(counts.malformed,1);assert.equal(counts.unknown,1);assert.equal(counts.incomplete,1);
    const transfers=trace.spans.filter(s=>s.name==='nix.transfer');

    assert.equal(transfers.length,2);
    const substitute=trace.spans.find(s=>s.name==='nix.substitute')!;

    assert(transfers.every(s=>s.parentSpanId===substitute.spanId));assert(transfers.some(s=>s.status.code===2));
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('OTLP export preserves real spans and rejects collector partial success',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'runner-otel-'));let rejected=false,body:any;
  const server=createServer(async(req,res)=>{let text='';

    for await(const part of req)text+=part;body=JSON.parse(text);res.setHeader('content-type','application/json');res.end(JSON.stringify(rejected?{partialSuccess:{rejectedSpans:'1'}}:{}));});

  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));

  try{const trace=new Trace(dir,'test');const span=trace.begin('otel.setup');

    span.end();trace.save();
    const endpoint=`http://127.0.0.1:${(server.address() as any).port}/v1/traces`;

    await trace.export(endpoint);assert.equal(body.resourceSpans[0].scopeSpans[0].spans[0].spanId,span.spanId);
    assert.equal(JSON.parse(await readFile(join(dir,'spans.otlp.json'),'utf8')).resourceSpans.length,1);
    rejected=true;await assert.rejects(trace.export(endpoint),/rejected spans/);
  }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(dir,{recursive:true,force:true});}
});

test('commands stream diagnostics, reject failed exits and stop on cancellation',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'runner-command-'));

  try{let stderr='';const out=await command([process.execPath,'-e','process.stdout.write("ready");process.stderr.write("native-event")'],{directory:dir,stderr:t=>stderr+=t});

    assert.equal(out.stdout,'ready');assert.equal(stderr,'native-event');
    await assert.rejects(command([process.execPath,'-e','process.exit(7)'],{directory:dir}),/exited 7/);
    const controller=new AbortController();const pending=command([process.execPath,'-e','setInterval(()=>{},1000)'],{directory:dir,signal:controller.signal});

    controller.abort(new Error('Cancelled by test'));await assert.rejects(pending,/Cancelled by test/);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('cleanup continues after failures and preserves each error',async()=>{
  const visited:string[]=[],first=new Error('stop failed'),second=new Error('service failed');
  const errors=await cleanupAll([
    async()=>{visited.push('container');

      throw first;},
    async()=>{visited.push('service');

      throw second;},
    async()=>{visited.push('network');},
  ]);

  assert.deepEqual(visited,['container','service','network']);assert.deepEqual(errors,[first,second]);
});

test('inspection preserves original evidence and new runs reject occupied output directories',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'runner-inspect-'));
  const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));

  try{
    const run=join(dir,'0-prepared-core');

    await mkdir(join(run,'otel'),{recursive:true});
    await writeFile(join(dir,'spans.otlp.json'),'original host evidence');
    await writeFile(join(dir,'failure.json'),'original failure evidence');
    const trace=new Trace(run,'test'),span=trace.begin('probe');

    span.end();trace.save();
    await writeFile(join(run,'otel/collector.jsonl'),JSON.stringify(trace.payload())+'\n');
    await writeFile(join(run,'result.json'),JSON.stringify({status:'passed'}));
    const before=await readFile(join(run,'spans.otlp.json'),'utf8');

    await command([process.execPath,'--experimental-strip-types',cli,'inspect','--output',dir],{directory:join(dir,'logs')});
    assert.equal(await readFile(join(dir,'spans.otlp.json'),'utf8'),'original host evidence');
    assert.equal(await readFile(join(run,'spans.otlp.json'),'utf8'),before);
    const inspection=JSON.parse(await readFile(join(dir,'inspection.json'),'utf8'));

    assert.equal(inspection.runs[0].collectorUniqueSpans,1);assert.equal(inspection.runs[0].missingCollectorSpans,0);
    await assert.rejects(command([process.execPath,'--experimental-strip-types',cli,'build','--output',dir],{directory:join(dir,'logs')}),/EEXIST/);
    assert.equal(await readFile(join(dir,'failure.json'),'utf8'),'original failure evidence');
    // A green result with absent collector evidence must fail inspection.
    await writeFile(join(run,'otel/collector.jsonl'),'');
    await assert.rejects(command([process.execPath,'--experimental-strip-types',cli,'inspect','--output',dir],{directory:join(dir,'logs')}),/collector-persisted/);
    assert(!(await readdir(dir)).includes('events.jsonl'));
  }finally{await rm(dir,{recursive:true,force:true});}
});
