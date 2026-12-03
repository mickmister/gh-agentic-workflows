import { parquetMetadataAsync,parquetReadObjects,type AsyncBuffer } from 'hyparquet';
import { bounded,bounds,byteSize,check,digest,validateDatasetSnapshot,queryInput,queryOutput,type Invocation,type QueryBinding,type Result } from './contracts.js';
/** Trusted host may tighten (never enlarge) limits for its deployment. Not query input. */
export function createQueryService(binding:QueryBinding,limits:Partial<Pick<typeof bounds,'readBytes'|'calls'|'logicalBytes'|'logicalCalls'|'resultBytes'|'deadlineMs'>> = {}) {
  const budget={...bounds,...limits};
  for(const [key,value] of Object.entries(limits)) check(Number.isSafeInteger(value)&&value>0&&value<=bounds[key as keyof typeof bounds],'Invalid host budget');
  let active=0;
  return async(raw:unknown,context:Invocation):Promise<Result>=>{
    const started=performance.now(),q=queryInput.parse(raw);
    check(context.actor&&context.callId,'Unbound invocation'); context.signal.throwIfAborted(); check(active<bounds.concurrency,'Query concurrency bound'); active++;
    const controller=new AbortController(),signal=AbortSignal.any([context.signal,controller.signal,AbortSignal.timeout(budget.deadlineMs)]);
    let readBytes=0,rangeCalls=0,logicalBytes=0,logicalCalls=0,scannedRows=0,inFlight=0;
    try {
      const snapshot=await validateDatasetSnapshot(await bounded(signal,()=>binding.resolve(context.actor,q.run,q.dataset,signal,q.snapshot))); signal.throwIfAborted();
      check(snapshot.provenance.run===q.run&&snapshot.provenance.dataset===q.dataset,'Scope mismatch');
      check(!q.snapshot||q.snapshot===snapshot.sha256,'Snapshot selection mismatch');
      // Validate the entire authorized selection before the first range read. Never stop
      // at result limit: selected objects still require schema/integrity/coverage checks.
      const rows:Record<string,any>[]=[];
      for(const m of snapshot.batches) {
        if(!m.object) continue;
        const ref=m.object;
        // Query-local, object-local authenticated block promise cache deduplicates aligned
        // and overlapping logical reads, including simultaneous footer/column reads.
        // At most datasetBytes retained across selected objects (one object at a time).
        const cache=new Map<number,Promise<ArrayBuffer>>();
        const file:AsyncBuffer={byteLength:ref.size,async slice(start,end=ref.size) {
          signal.throwIfAborted(); check(Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&end>start&&end<=ref.size,'Invalid range');
          check(end-start<=bounds.rangeBytes,'Logical range byte bound');
          check(++logicalCalls<=budget.logicalCalls&&(logicalBytes+=end-start)<=budget.logicalBytes,'Logical byte/call bound');
          check(inFlight<bounds.rangeConcurrency,'Range concurrency bound'); inFlight++;
          try {
            const output=new Uint8Array(end-start);
            for(let block=Math.floor(start/bounds.blockBytes);block<Math.ceil(end/bounds.blockBytes);block++) {
              signal.throwIfAborted();
              const a=block*bounds.blockBytes,b=Math.min(a+bounds.blockBytes,ref.size);
              let pending=cache.get(block);
              if(!pending) {
                check(++rangeCalls<=budget.calls&&(readBytes+=b-a)<=budget.readBytes,'Scan byte/call bound');
                pending=(async()=>{
                  const data=await bounded(signal,()=>binding.read(ref,a,b,signal));signal.throwIfAborted();
                  check(data.byteLength===b-a&&await digest(data)===ref.blocks[block],'Corrupt/truncated range');return data;
                })();cache.set(block,pending);
              }
              const data=await pending;signal.throwIfAborted();
              const lo=Math.max(start,a),hi=Math.min(end,b);
              output.set(new Uint8Array(data,lo-a,hi-lo),lo-start);
            }
            return output.buffer;
          } finally {inFlight--;}
        }};
        const metadata=await parquetMetadataAsync(file,{initialFetchSize:8});
        check(BigInt(metadata.num_rows)===BigInt(ref.rows)&&metadata.row_groups.length<=bounds.rows,'Parquet row bound/mismatch');
        check(metadata.key_value_metadata?.some(k=>k.key==='workflow.telemetry.schema'&&k.value==='1'),'Unsupported Parquet schema');
        check(metadata.schema.length===11 && metadata.schema.slice(1).every(s=>s.type==='BYTE_ARRAY' && s.converted_type==='UTF8') && metadata.schema.slice(1).map(s=>s.name).join(',')==='traceId,spanId,parentSpanId,name,startTimeUnixNano,endTimeUnixNano,span,resource,scope,provenance','Unsupported physical schema');
        const needed=new Set(q.columns),w=q.where;
        if(w?.traceId) needed.add('traceId'); if(w?.name) needed.add('name'); if(w?.startAt) needed.add('startTimeUnixNano');
        const source=await parquetReadObjects({file,metadata,columns:[...needed],rowStart:0,rowEnd:ref.rows}); signal.throwIfAborted();scannedRows+=source.length;
        for(const row of source) {
          if(w&&((w.traceId&&row.traceId!==w.traceId)||(w.name&&row.name!==w.name)||(w.startAt&&BigInt(row.startTimeUnixNano)<BigInt(w.startAt)))) continue;
          if(rows.length>=q.limit) continue;
          const result:Record<string,any>={}; for(const key of q.columns) result[key]=['span','resource','scope','provenance'].includes(key)?JSON.parse(row[key]):row[key];
          rows.push(result); check(byteSize(rows)<=budget.resultBytes,'Result byte bound');
        }
      }
      signal.throwIfAborted();
      return queryOutput.parse({rows,coverage:snapshot.coverage,snapshot,reference:snapshot.batches.length===1?snapshot.batches[0].object:null,metrics:{readBytes,rangeCalls,logicalBytes,logicalCalls,scannedRows,elapsedMs:performance.now()-started}});
    } finally {controller.abort();active--;}
  };
}
