import { parquetMetadataAsync,parquetReadObjects,type AsyncBuffer } from 'hyparquet';
import { bounded,bounds,byteSize,check,digest,manifestSchema,queryInput,queryOutput,type Invocation,type QueryBinding,type Result } from './contracts.js';
export function createQueryService(binding:QueryBinding) {
  let active=0;
  return async(raw:unknown,context:Invocation):Promise<Result>=>{
    const started=performance.now(),q=queryInput.parse(raw);
    check(context.actor&&context.callId,'Unbound invocation'); context.signal.throwIfAborted(); check(active<bounds.concurrency,'Query concurrency bound'); active++;
    const signal=AbortSignal.any([context.signal,AbortSignal.timeout(bounds.deadlineMs)]); let readBytes=0,rangeCalls=0;
    try {
      const m=manifestSchema.parse(await bounded(signal,()=>binding.resolve(context.actor,q.run,q.dataset,signal))); signal.throwIfAborted();
      check(m.provenance.run===q.run&&m.provenance.dataset===q.dataset,'Scope mismatch');
      if(!m.object) return queryOutput.parse({rows:[],coverage:m.coverage,reference:null,metrics:{readBytes,rangeCalls,scannedRows:0,elapsedMs:performance.now()-started}});
      const ref=m.object; let inFlight=0;
      const file:AsyncBuffer={byteLength:ref.size,async slice(start,end=ref.size) {
        signal.throwIfAborted(); check(Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&end>start&&end<=ref.size,'Invalid range');
        check(end-start<=bounds.rangeBytes,'Range byte bound'); check(inFlight<16,'Range concurrency bound'); inFlight++;
        try {
          const first=Math.floor(start/bounds.blockBytes),last=Math.ceil(end/bounds.blockBytes),pieces:Uint8Array[]=[];
          for(let block=first;block<last;block++) {
            const a=block*bounds.blockBytes,b=Math.min(a+bounds.blockBytes,ref.size);
            check(++rangeCalls<=bounds.calls&&(readBytes+=b-a)<=bounds.readBytes,'Scan byte/call bound');
            const data=await bounded(signal,()=>binding.read(ref,a,b,signal)); signal.throwIfAborted();
            check(data.byteLength===b-a&&await digest(data)===ref.blocks[block],'Corrupt/truncated range'); pieces.push(new Uint8Array(data));
          }
          const joined=new Uint8Array(pieces.reduce((n,p)=>n+p.length,0)); let offset=0; for(const p of pieces) {joined.set(p,offset);offset+=p.length;}
          return joined.buffer.slice(start-first*bounds.blockBytes,end-first*bounds.blockBytes);
        } finally {inFlight--;}
      }};
      const metadata=await parquetMetadataAsync(file,{initialFetchSize:8});
      check(BigInt(metadata.num_rows)===BigInt(ref.rows)&&metadata.row_groups.length<=bounds.rows,'Parquet row bound/mismatch');
      check(metadata.key_value_metadata?.some(k=>k.key==='workflow.telemetry.schema'&&k.value==='1'),'Unsupported Parquet schema');
      check(metadata.schema.length===11 && metadata.schema.slice(1).every(s=>s.type==='BYTE_ARRAY' && s.converted_type==='UTF8') && metadata.schema.slice(1).map(s=>s.name).join(',')==='traceId,spanId,parentSpanId,name,startTimeUnixNano,endTimeUnixNano,span,resource,scope,provenance','Unsupported physical schema');
      const needed=new Set(q.columns),w=q.where;
      if(w?.traceId) needed.add('traceId'); if(w?.name) needed.add('name'); if(w?.startAt) needed.add('startTimeUnixNano');
      const source=await parquetReadObjects({file,metadata,columns:[...needed],rowStart:0,rowEnd:ref.rows}); signal.throwIfAborted();
      const rows:Record<string,any>[]=[];
      for(const row of source) {
        if(w&&((w.traceId&&row.traceId!==w.traceId)||(w.name&&row.name!==w.name)||(w.startAt&&BigInt(row.startTimeUnixNano)<BigInt(w.startAt)))) continue;
        if(rows.length>=q.limit) break;
        const result:Record<string,any>={}; for(const key of q.columns) result[key]=['span','resource','scope','provenance'].includes(key)?JSON.parse(row[key]):row[key];
        rows.push(result); check(byteSize(rows)<=bounds.resultBytes,'Result byte bound');
      }
      return queryOutput.parse({rows,coverage:m.coverage,reference:ref,metrics:{readBytes,rangeCalls,scannedRows:source.length,elapsedMs:performance.now()-started}});
    } finally {active--;}
  };
}
