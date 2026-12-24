import assert from 'node:assert/strict';
import {readFile,readdir,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';
import type {Span} from './telemetry.ts';

export async function inspectRun(directory:string){
  const result=JSON.parse(await readFile(join(directory,'result.json'),'utf8'));
  const exported=new Map<string,Span>();
  const file=join(directory,'otel/collector.jsonl');

  assert((await stat(file)).size<64_000_000,'Collector evidence exceeds inspection bound');

  for await(const line of createInterface({input:createReadStream(file),crlfDelay:Infinity})){
    if(!line.trim())continue;

    const payload=JSON.parse(line);

    for(const r of payload.resourceSpans??[])for(const s of r.scopeSpans??[])for(const span of s.spans??[]){
      assert(/^[a-f0-9]{32}$/.test(span.traceId)&&/^[a-f0-9]{16}$/.test(span.spanId),'Invalid native span identity');
      exported.set(`${span.traceId}:${span.spanId}`,span);
    }
  }

  const saved=JSON.parse(await readFile(join(directory,'spans.otlp.json'),'utf8'));
  const expected:Span[]=saved.resourceSpans.flatMap((r:any)=>r.scopeSpans.flatMap((s:any)=>s.spans));
  const missing=expected.filter(s=>!exported.has(`${s.traceId}:${s.spanId}`));

  if(result.status==='passed')assert.equal(missing.length,0,'Successful run lacks collector-persisted spans');

  const rows=[...exported.values()].map(s=>({name:s.name,spanId:s.spanId,ms:Number(BigInt(s.endTimeUnixNano)-BigInt(s.startTimeUnixNano))/1e6,failed:s.status?.code===2}));
  const total=(name:string)=>rows.filter(r=>r.name===name).reduce((n,r)=>n+r.ms,0);
  const transfers=rows.filter(r=>r.name==='nix.transfer');

  return {status:result.status,workload:result.workload,policy:result.policy,milestones:result.milestones,heavyStateAtInspection:result.heavyStateAtInspection,
    collectorUniqueSpans:exported.size,missingCollectorSpans:missing.length,failedSpans:rows.filter(s=>s.failed).length,
    phaseMs:Object.fromEntries(['nix.setup','agent.runtime.setup','otel.setup','otel.start-and-verify','command.wait.check','command.wait.browser','command.wait.android','command.wait.docker'].map(n=>[n,total(n)])),
    transferActivities:transfers.length,transferActivitySumMs:transfers.reduce((n,r)=>n+r.ms,0),overlappingDurationsAreNotElapsedTime:true,
    slowestTransfers:transfers.sort((a,b)=>b.ms-a.ms).slice(0,5),profiles:result.profiles,coverage:result.coverage,modelSessionObserved:result.modelSessionObserved};
}

export async function inspectComparison(directory:string){
  const rows=[];

  for(const entry of await readdir(directory,{withFileTypes:true}))if(entry.isDirectory()&&/^\d+-(runtime-install|prepared-core)$/.test(entry.name))rows.push({run:entry.name,...await inspectRun(join(directory,entry.name))});
  assert(rows.length,'No retained run results');

  return {runs:rows,winner:null};
}
