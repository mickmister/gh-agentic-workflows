import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,copyFile,writeFile,symlink,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
// Copy only the real producer's four runtime source dependencies into private HOME.
// This is test isolation, not a shipped source-built operational runtime.
const dir=await mkdtemp(join(process.env.HOME,'telemetry-producer-'));
let ExecutionEvidence,sessionSpan;
try {
  await writeFile(join(dir,'package.json'),'{"type":"module"}');
  await symlink(new URL('../node_modules',import.meta.url).pathname,join(dir,'node_modules'),'dir');
  for(const name of ['execution','core','development-context','diagnostics']) await copyFile(new URL('../../../.github/qrspi-hosted/'+name+'.ts',import.meta.url),join(dir,name+'.ts'));
  ({ExecutionEvidence,sessionSpan}=await import(pathToFileURL(join(dir,'execution.ts')).href));
} finally {await rm(dir,{recursive:true,force:true});}
import {createProducerBinding} from '../dist/node.js';
import {createQueryService} from '../dist/index.js';
test('unmodified ExecutionEvidence persistence seam encodes before upload, keeps chunks separate and links real spans',async()=>{
  const signal=new AbortController().signal,objects=new Map(),manifests=[],chunks=[];
  const producer=createProducerBinding({run:'r',dataset:'d',executionId:'123-1',sourceSha:'a1082bec08e633f72ff5de56a89ae6e540bd2a56',producer:'ExecutionEvidence'}, {async create(ref,bytes) {assert.equal(new TextDecoder().decode(bytes.slice(0,4)),'PAR1');objects.set(ref.sha256,bytes);}},signal);
  const evidence=new ExecutionEvidence({workspace:'test',workspace_ref:'ws-test',process:'test',bead:'task'},'123-1',async(suffix,value)=>{
    if(suffix.startsWith('chunks/')) {chunks.push(value);return;}
    assert.match(suffix,/^spans\//);
    manifests.push(await producer.persist(value,{state:'partial',expectedSpans:null,observedSpans:1,reason:'open-tail'}));
  });
  try {
    const parent=await evidence.begin('session',{sessionId:'parent',sourceSha:'a'.repeat(40)},sessionSpan('parent'));
    const child=await evidence.begin('worker',{sessionId:'child',parentId:'parent',sourceSha:'b'.repeat(40)},sessionSpan('child'));
    await child();await parent();await evidence.close();producer.close();
    assert.equal(objects.size,2);assert.ok(chunks.length>0);
    const m=manifests[0],service=createQueryService({resolve:async()=>m,read:async(ref,a,b)=>objects.get(ref.sha256).slice(a,b)});
    const result=await service({run:'r',dataset:'d',columns:['span','resource'],limit:1},{actor:'owner',callId:'test',signal});
    const span=result.rows[0].span;
    assert.equal(span.parentSpanId,sessionSpan('parent'));assert.equal(span.traceId,evidence.traceId);
    assert.equal(span.attributes.find(a=>a.key==='qrspi.sessionId').value.stringValue,'child');
    assert.equal(span.attributes.find(a=>a.key==='qrspi.sourceSha').value.stringValue,'b'.repeat(40));
    assert.ok(span.attributes.find(a=>a.key==='qrspi.duration_ms').value.doubleValue>=0);
    assert.ok(BigInt(span.endTimeUnixNano)>=BigInt(span.startTimeUnixNano));
    assert.equal(result.coverage.state,'partial');
  } finally {await evidence.close();}
});
