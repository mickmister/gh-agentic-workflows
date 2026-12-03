import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createProducerBinding,normalize} from '../dist/node.js';
import {createQueryService,bounds,digest,createDatasetSnapshot} from '../dist/index.js';
import {invoke} from '../dist/definitions.js';
const signal=new AbortController().signal;
const provenance={run:'r1',dataset:'d1',executionId:'123-1',sourceSha:'a1082bec08e633f72ff5de56a89ae6e540bd2a56',producer:'ExecutionEvidence'};
const coverage={state:'complete',expectedSpans:1,observedSpans:1,reason:'producer-settled'};
const span={traceId:'a'.repeat(32),spanId:'b'.repeat(16),parentSpanId:'c'.repeat(16),name:'test',startTimeUnixNano:'1800000000000000001',endTimeUnixNano:'1800000000000000019',status:{code:1},attributes:[{key:'integer',value:{intValue:'9223372036854775807'}},{key:'zero',value:{doubleValue:0}},{key:'bool',value:{boolValue:false}},{key:'mixed',value:{arrayValue:{values:[{stringValue:'a'},{intValue:'-3'}]}}}],events:[{name:'event',timeUnixNano:'1800000000000000002'}],futureField:'retained'};
const payload=(spans=[span])=>({resourceSpans:[{resource:{attributes:[{key:'service.name',value:{stringValue:'fixture'}}]},schemaUrl:'resource-v1',scopeSpans:[{scope:{name:'test',version:'1'},schemaUrl:'scope-v1',spans}]}]});
const request={run:'r1',dataset:'d1',columns:['span','resource','scope','provenance','parentSpanId'],limit:1};
const ctx={actor:'owner',callId:'call',signal};
async function fixture(input=payload(),cov=coverage,prov=provenance) {
  let bytes,manifest,uploads=0,encodeMs=0,uploadMs=0; const ranges=[]; const started=performance.now();
  const producer=createProducerBinding(prov,{async create(ref,data,s) {encodeMs=performance.now()-started;const uploadStarted=performance.now();s.throwIfAborted();assert.equal(new TextDecoder().decode(data.slice(0,4)),'PAR1');assert.equal(await digest(data),ref.sha256);bytes=data;uploads++;uploadMs=performance.now()-uploadStarted;}},signal);
  manifest=await producer.persist(input,cov);
  const binding={async resolve(actor,run,dataset) {assert.equal(actor,'owner','denied');assert.equal(run,'r1','denied');assert.equal(dataset,'d1','denied');return createDatasetSnapshot(prov,[manifest],manifest.coverage);},async read(ref,a,b,s) {s.throwIfAborted();assert.equal(ref.sha256,manifest.object.sha256);ranges.push([a,b]);return bytes.slice(a,b);}};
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
  const service=createQueryService({resolve:async()=>createDatasetSnapshot(provenance,[],missing.coverage),read:async()=>{throw Error('must not read');}});
  assert.equal((await service(request,ctx)).coverage.state,'missing');
  const partial=await fixture(payload(),{state:'partial',expectedSpans:null,observedSpans:1,reason:'open-tail'});
  assert.equal((await createQueryService(partial.binding)(request,ctx)).coverage.state,'partial');
});
test('scope denial, malformed/versioned manifests, unsafe values, limits, corruption, transport/upload errors and abort',async()=>{
  const f=await fixture(),service=createQueryService(f.binding);
  await assert.rejects(service({...request,run:'other'},ctx),/denied/);
  await assert.rejects(service({...request,limit:65},ctx)); await assert.rejects(service({...request,key:'private/path'},ctx));
  await assert.rejects(service(request,{...ctx,signal:AbortSignal.abort()}));
  await assert.rejects(createQueryService({...f.binding,resolve:async()=>({...await createDatasetSnapshot(provenance,[f.manifest],coverage),schemaVersion:2})})(request,ctx));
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
    const service=createQueryService({resolve:async()=>createDatasetSnapshot(provenance,[{schemaVersion:1,provenance,coverage,object:reference}],coverage),read:async(r,a,b)=>bytes.slice(a,b)});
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

test('20,000-character logical column read and nested/multirow near-envelope data use authenticated physical blocks',async()=>{
  const large={traceId:'a'.repeat(32),spanId:'b'.repeat(16),name:'L',startTimeUnixNano:'1800000000000000001',endTimeUnixNano:'1800000000000000002',attributes:[{key:'large12345',value:{stringValue:'x'.repeat(20000)}}]};
  const input={resourceSpans:[{scopeSpans:[{spans:[large]}]}]};
  assert.equal(JSON.stringify(input).length,20279);
  const f=await fixture(input,coverage,{...provenance,executionId:'e'.repeat(11)});
  const result=await createQueryService(f.binding)({...request,columns:['span']},ctx);
  assert.deepEqual(result.rows,[{span:large}]);
  assert.equal(f.bytes.byteLength,21884);assert.ok(result.metrics.logicalBytes>16384);
  assert.ok(result.metrics.readBytes<=f.bytes.byteLength);
  assert.ok(f.ranges.every(([a,b])=>a%bounds.blockBytes===0&&b-a<=bounds.blockBytes));
  assert.equal(new Set(f.ranges.map(([a])=>a)).size,f.ranges.length,'overlapping logical reads share authenticated blocks');
  const nested={...span,attributes:[{key:'nested',value:{kvlistValue:{values:[{key:'array',value:{arrayValue:{values:[{stringValue:'z'.repeat(1600)},{boolValue:false},{intValue:'18446744073709551615'}]}}}]}}}]};
  const many=Array.from({length:48},(_,n)=>({...nested,spanId:n.toString(16).padStart(16,'0')}));
  const manyInput=payload(many);assert.ok(JSON.stringify(manyInput).length>100000);assert.ok(JSON.stringify(manyInput).length<bounds.inputBytes);
  const multi=await fixture(manyInput,{...coverage,expectedSpans:48,observedSpans:48});
  const projected=await createQueryService(multi.binding)({...request,columns:['span'],limit:1},ctx);
  assert.deepEqual(projected.rows,[{span:many[0]}]);assert.equal(projected.metrics.scannedRows,48);
  assert.ok(projected.metrics.readBytes<=multi.bytes.byteLength);assert.ok(multi.bytes.byteLength<bounds.objectBytes);
  console.log(JSON.stringify({largeInputBytes:JSON.stringify(input).length,largeParquetBytes:f.bytes.byteLength,multiInputBytes:JSON.stringify(manyInput).length,multiParquetBytes:multi.bytes.byteLength,largeMetrics:result.metrics,multiMetrics:projected.metrics}));
});

test('tiny deterministic host budgets enforce physical bytes/calls, logical bytes/calls, result bytes and stalled deadline',async()=>{
  const f=await fixture();
  for(const limits of [{readBytes:1},{calls:1},{logicalBytes:1},{logicalCalls:1},{resultBytes:1}]) {
    await assert.rejects(createQueryService(f.binding,limits)(request,ctx),/bound/);
  }
  assert.throws(()=>createQueryService(f.binding,{calls:bounds.calls+1}),/budget/);
  assert.throws(()=>normalize(payload([{...span,attributes:[{key:'huge',value:{stringValue:'x'.repeat(bounds.inputBytes)}}]}]),provenance),/input byte/);
  // Tight host encoded-object cap tests conversion rejection before upload.
  let uploads=0;
  const producer=createProducerBinding(provenance,{create:async()=>{uploads++;}},signal,{objectBytes:1024});
  const repeated=payload(Array.from({length:64},(_,i)=>({...span,spanId:i.toString(16).padStart(16,'0')})));
  repeated.resourceSpans[0].resource.attributes.push({key:'large-resource',value:{stringValue:'y'.repeat(5000)}});
  assert.ok(JSON.stringify(repeated).length<bounds.inputBytes);
  await assert.rejects(producer.persist(repeated,{...coverage,expectedSpans:64,observedSpans:64}),/Encoded byte bound/);assert.equal(uploads,0);
  // Keep test process alive: AbortSignal.timeout is intentionally unref'ed by Node.
  const keepAlive=setInterval(()=>{},1000);
  try {
    const start=performance.now();
    await assert.rejects(createQueryService({...f.binding,read:async()=>new Promise(()=>{})},{deadlineMs:20})(request,ctx),/timeout/i);
    assert.ok(performance.now()-start<1000);
  } finally {clearInterval(keepAlive);}
});

test('every falsy rejection permanently latches original failure without retry; close exposes no upload receipt',async()=>{
  for(const error of [undefined,null,false,0,'',new Error('uncertain')]) {
    let calls=0;
    const producer=createProducerBinding(provenance,{create:async()=>{calls++;throw error;}},signal);
    let caught=false;
    try {await producer.persist(payload(),coverage);} catch(actual) {caught=true;assert.equal(actual,error);}
    assert.equal(caught,true);assert.deepEqual(producer.failureReason(),{failed:true,error});
    await assert.rejects(producer.persist(payload(),coverage),/failed/);assert.equal(calls,1);
    assert.deepEqual(producer.close(),[]);
  }
});

test('immutable dataset snapshots preserve prior selection, require exact pins and retain missing coverage',async()=>{
  const f=await fixture();
  const old=await f.producer.snapshot({state:'partial',expectedSpans:null,observedSpans:1,reason:'open-tail'});
  const originalBytes=f.bytes;const originalHash=old.sha256;assert.ok(Object.isFrozen(old.batches[0].object.blocks));
  await f.producer.persist(payload([{...span,spanId:'e'.repeat(16)}]),coverage);
  const latest=await f.producer.snapshot({...coverage,expectedSpans:2,observedSpans:2});
  assert.notEqual(latest.sha256,originalHash);assert.equal(old.batches.length,1);
  assert.throws(()=>{old.batches.push(f.manifest);});
  let reads=0;
  await assert.rejects(createQueryService({resolve:async()=>latest,read:async()=>{reads++;}})({...request,snapshot:old.sha256},ctx),/selection mismatch/);assert.equal(reads,0);
  const missing={schemaVersion:1,provenance,object:null,coverage:{state:'missing',expectedSpans:null,observedSpans:0,reason:'not-observed'}};
  const partial=await createDatasetSnapshot(provenance,[f.manifest,missing],{state:'partial',expectedSpans:2,observedSpans:1,reason:'producer-failure'});
  const output=await createQueryService({...f.binding,resolve:async()=>partial,read:async(ref,a,b)=>originalBytes.slice(a,b)})(request,ctx);
  assert.equal(output.coverage.state,'partial');assert.equal(output.coverage.expectedSpans,2);assert.equal(output.snapshot.batches[1].coverage.state,'missing');
  await assert.rejects(createDatasetSnapshot(provenance,[f.manifest,missing],{...coverage,expectedSpans:1,observedSpans:1}),/Inconsistent/);
  await assert.rejects(createDatasetSnapshot(provenance,[{...f.manifest,provenance:{...provenance,dataset:'other'}}],coverage),/Inconsistent/);
  await assert.rejects(createQueryService({...f.binding,resolve:async()=>({...old,sha256:'f'.repeat(64)})})(request,ctx),/integrity/);
});

test('stalled uploads deadline settles and latches; active close does not pretend to flush; receipts do not mutate producer pins',async()=>{
  let entered;const ready=new Promise(r=>entered=r);let calls=0;
  const producer=createProducerBinding(provenance,{create:async()=>{calls++;entered();return new Promise(()=>{});}},signal,{deadlineMs:30});
  const keepAlive=setInterval(()=>{},1000);
  try {
    const pending=producer.persist(payload(),coverage);await ready;
    assert.throws(()=>producer.close(),/Flush in progress/);
    await assert.rejects(pending,/timeout/i);
    assert.equal(producer.failureReason().failed,true);
    await assert.rejects(producer.persist(payload(),coverage),/failed/);assert.equal(calls,1);
    assert.deepEqual(producer.close(),[]);
    await assert.rejects(producer.snapshot({...coverage,expectedSpans:0,observedSpans:0}),/Failed producer/);
    const partial=await producer.snapshot({state:'partial',expectedSpans:null,observedSpans:0,reason:'producer-failure'});
    assert.equal(partial.coverage.state,'partial');assert.equal(partial.batches.length,0);
  } finally {clearInterval(keepAlive);}
  const f=await fixture();const before=await f.producer.snapshot(coverage);
  f.manifest.object.blocks[0]='f'.repeat(64);f.manifest.provenance.dataset='mutated';
  assert.equal((await f.producer.snapshot(coverage)).sha256,before.sha256);
});
