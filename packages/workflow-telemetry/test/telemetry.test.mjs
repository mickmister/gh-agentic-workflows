import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createProducerBinding,normalize} from '../dist/node.js';
import {createQueryService,bounds,digest} from '../dist/index.js';
import {invoke} from '../dist/definitions.js';
const signal=new AbortController().signal;
const provenance={run:'r1',dataset:'d1',executionId:'123-1',sourceSha:'a1082bec08e633f72ff5de56a89ae6e540bd2a56',producer:'ExecutionEvidence'};
const coverage={state:'complete',expectedSpans:1,observedSpans:1,reason:'producer-settled'};
const span={traceId:'a'.repeat(32),spanId:'b'.repeat(16),parentSpanId:'c'.repeat(16),name:'test',startTimeUnixNano:'1800000000000000001',endTimeUnixNano:'1800000000000000019',status:{code:1},attributes:[{key:'integer',value:{intValue:'9223372036854775807'}},{key:'zero',value:{doubleValue:0}},{key:'bool',value:{boolValue:false}},{key:'mixed',value:{arrayValue:{values:[{stringValue:'a'},{intValue:'-3'}]}}}],events:[{name:'event',timeUnixNano:'1800000000000000002'}],futureField:'retained'};
const payload=(spans=[span])=>({resourceSpans:[{resource:{attributes:[{key:'service.name',value:{stringValue:'fixture'}}]},schemaUrl:'resource-v1',scopeSpans:[{scope:{name:'test',version:'1'},schemaUrl:'scope-v1',spans}]}]});
const request={run:'r1',dataset:'d1',columns:['span','resource','scope','provenance','parentSpanId'],limit:1};
const ctx={actor:'owner',callId:'call',signal};
async function fixture(input=payload(),cov=coverage) {
  let bytes,manifest,uploads=0,encodeMs=0,uploadMs=0; const ranges=[]; const started=performance.now();
  const producer=createProducerBinding(provenance,{async create(ref,data,s) {encodeMs=performance.now()-started;const uploadStarted=performance.now();s.throwIfAborted();assert.equal(new TextDecoder().decode(data.slice(0,4)),'PAR1');assert.equal(await digest(data),ref.sha256);bytes=data;uploads++;uploadMs=performance.now()-uploadStarted;}},signal);
  manifest=await producer.persist(input,cov);
  const binding={async resolve(actor,run,dataset) {assert.equal(actor,'owner','denied');assert.equal(run,'r1','denied');assert.equal(dataset,'d1','denied');return manifest;},async read(ref,a,b,s) {s.throwIfAborted();assert.equal(ref.sha256,manifest.object.sha256);ranges.push([a,b]);return bytes.slice(a,b);}};
  return {producer,manifest,bytes,binding,ranges,uploads,encodeMs,uploadMs};
}
test('real Parquet, exact typed OTLP, projected authenticated range query and shared definition parity',async()=>{
  const f=await fixture(),service=createQueryService(f.binding),result=await service(request,ctx);
  assert.deepEqual(result.rows[0].span,span);assert.equal(result.rows[0].parentSpanId,span.parentSpanId);
  assert.equal(result.rows[0].span.attributes.find(a=>a.key==='absent'),undefined);
  assert.equal(result.rows[0].provenance.sourceSha,provenance.sourceSha);
  const via=await invoke({...ctx,query:service},request);assert.deepEqual(via.rows,result.rows);
  assert.ok(f.ranges.some(([a,b])=>a>0&&b-a<f.bytes.byteLength));
  assert.ok(result.metrics.readBytes>0&&result.metrics.rangeCalls>1);
  console.log(JSON.stringify({fixtureOnly:true,encodedBytes:f.bytes.byteLength,uploadedBytes:f.bytes.byteLength,uploadCalls:f.uploads,encodeMs:f.encodeMs,fixtureUploadMs:f.uploadMs,...result.metrics}));
});
test('empty complete differs from missing and partial; late records rejected after close',async()=>{
  const f=await fixture(payload([]),{...coverage,expectedSpans:0,observedSpans:0});
  assert.deepEqual((await createQueryService(f.binding)(request,ctx)).rows,[]);
  f.producer.close();await assert.rejects(f.producer.persist(payload(),coverage),/closed/);
  const missing={...f.manifest,object:null,coverage:{state:'missing',expectedSpans:null,observedSpans:0,reason:'not-observed'}};
  const service=createQueryService({resolve:async()=>missing,read:async()=>{throw Error('must not read');}});
  assert.equal((await service(request,ctx)).coverage.state,'missing');
  const partial=await fixture(payload(),{state:'partial',expectedSpans:null,observedSpans:1,reason:'open-tail'});
  assert.equal((await createQueryService(partial.binding)(request,ctx)).coverage.state,'partial');
});
test('scope denial, malformed/versioned manifests, unsafe values, limits, corruption, transport/upload errors and abort',async()=>{
  const f=await fixture(),service=createQueryService(f.binding);
  await assert.rejects(service({...request,run:'other'},ctx),/denied/);
  await assert.rejects(service({...request,limit:65},ctx)); await assert.rejects(service({...request,key:'private/path'},ctx));
  await assert.rejects(service(request,{...ctx,signal:AbortSignal.abort()}));
  await assert.rejects(createQueryService({...f.binding,resolve:async()=>({...f.manifest,schemaVersion:2})})(request,ctx));
  for(const read of [async()=>{throw Error('range unavailable');},async()=>new ArrayBuffer(1),async(r,a,b)=>new ArrayBuffer(b-a)]) await assert.rejects(createQueryService({...f.binding,read})(request,ctx));
  for(const bad of [payload([{...span,startTimeUnixNano:1800000000000000000}]),payload([{...span,attributes:[{key:'n',value:{intValue:9007199254740992}}]}]),{events:[]}]) assert.throws(()=>normalize(bad,provenance));
  const producer=createProducerBinding(provenance,{create:async()=>{throw Error('upload unavailable');}},signal);
  await assert.rejects(producer.persist(payload(),coverage),/upload unavailable/); await assert.rejects(producer.persist(payload(),coverage),/failed/);
  const aborted=createProducerBinding(provenance,{create:async()=>assert.fail()},AbortSignal.abort()); await assert.rejects(aborted.persist(payload(),coverage));
});
test('bounded rows, batches and concurrency; predicates are typed and bounded',async()=>{
  assert.throws(()=>normalize(payload(Array(65).fill(span)),provenance),/row bound/);
  const f=await fixture(payload([span,{...span,spanId:'d'.repeat(16),name:'other'}]),{...coverage,expectedSpans:2,observedSpans:2});
  const service=createQueryService(f.binding);
  assert.equal((await service({...request,where:{name:'other',startAt:span.startTimeUnixNano}},ctx)).rows[0].span.name,'other');
  let release;const gate=new Promise(r=>release=r);
  const busy=createQueryService({...f.binding,resolve:async(...args)=>{await gate;return f.binding.resolve(...args);}});
  const a=busy(request,ctx),b=busy(request,ctx);await assert.rejects(busy(request,ctx),/concurrency/);release();await Promise.all([a,b]);
  for(let n=1;n<bounds.batches;n++) await f.producer.persist(payload(),coverage);
  await assert.rejects(f.producer.persist(payload(),coverage),/Batch count/);
});
test('authenticated but unsupported/corrupt Parquet rejected; mid-flight cancellation bounds caller latency',async()=>{
  const {parquetWriteBuffer}=await import('hyparquet-writer');
  for(const bytes of [parquetWriteBuffer({columnData:[{name:'traceId',type:'STRING',data:['a']}],kvMetadata:[{key:'workflow.telemetry.schema',value:'2'}]}),new TextEncoder().encode('PAR1invalid footerPAR1').buffer]) {
    const blocks=[];for(let a=0;a<bytes.byteLength;a+=bounds.blockBytes) blocks.push(await digest(bytes.slice(a,a+bounds.blockBytes)));
    const reference={schemaVersion:1,sha256:await digest(bytes),size:bytes.byteLength,rows:1,blocks};
    const service=createQueryService({resolve:async()=>({schemaVersion:1,provenance,coverage,object:reference}),read:async(r,a,b)=>bytes.slice(a,b)});
    await assert.rejects(service(request,ctx));
  }
  const f=await fixture(),controller=new AbortController();
  let entered;const ready=new Promise(r=>entered=r);
  const service=createQueryService({...f.binding,read:async()=>{entered();return new Promise(()=>{});}});
  const query=service(request,{...ctx,signal:controller.signal});await ready;controller.abort();await assert.rejects(query);
  let uploadStarted;const uploadReady=new Promise(r=>uploadStarted=r),abort=new AbortController();
  const producer=createProducerBinding(provenance,{create:async()=>{uploadStarted();return new Promise(()=>{});}},abort.signal);
  const pending=producer.persist(payload(),coverage);await uploadReady;abort.abort();await assert.rejects(pending);
  assert.equal(producer.close().length,0); // Not a receipt: an uncooperative adapter's effect is uncertain.
});
