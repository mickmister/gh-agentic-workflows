import { parquetWriteBuffer } from 'hyparquet-writer';
import { bounded, bounds, columns, check, digest, coverageSchema, manifestSchema, provenanceSchema, type Coverage, type Manifest, type Provenance, type Reference, createDatasetSnapshot, type DatasetCoverage } from './contracts.js';
import { normalize } from './otel.js';
export { normalize } from './otel.js';
export interface UploadBinding {
  /** Trusted scoped private create-only I/O. Must honor signal; no credentials/keys from query input. */
  create(reference:Reference,bytes:ArrayBuffer,signal:AbortSignal):Promise<void>;
}
/** Each persistence call flushes one bounded batch. No timer/retained queue/late mutation. */
export function createProducerBinding(provenance:Provenance,io:UploadBinding,signal:AbortSignal,limits:Partial<Pick<typeof bounds,'objectBytes'|'deadlineMs'>> = {}) {
  const budget={...bounds,...limits};
  for(const [key,value] of Object.entries(limits)) check(Number.isSafeInteger(value)&&value>0&&value<=bounds[key as keyof typeof bounds],'Invalid host budget');
  provenance=provenanceSchema.parse(provenance);
  let batches=0,active=false,closed=false,failed=false,failure:unknown;
  const manifests:Manifest[]=[];
  return {
    async persist(otlp:unknown,coverage:Coverage):Promise<Manifest> {
      signal.throwIfAborted(); check(!closed&&!active&&!failed,'Producer closed/busy/failed'); check(++batches<=bounds.batches,'Batch count bound'); active=true;
      const deadline=AbortSignal.any([signal,AbortSignal.timeout(budget.deadlineMs)]);
      try {
        const rows=normalize(otlp,provenance); coverage=coverageSchema.parse(coverage); check(rows.length===coverage.observedSpans,'Coverage row mismatch');
        const bytes=parquetWriteBuffer({columnData:columns.map(name=>({name,type:'STRING',data:rows.map(row=>row[name])})),codec:'UNCOMPRESSED',rowGroupSize:bounds.rows,pageSize:8192,kvMetadata:[{key:'workflow.telemetry.schema',value:'1'}]});
        check(bytes.byteLength<=budget.objectBytes,'Encoded byte bound'); deadline.throwIfAborted();
        const blocks:string[]=[]; for(let start=0;start<bytes.byteLength;start+=bounds.blockBytes) blocks.push(await digest(bytes.slice(start,start+bounds.blockBytes)));
        const reference:Reference={schemaVersion:1,sha256:await digest(bytes),size:bytes.byteLength,rows:rows.length,blocks};
        const manifest=manifestSchema.parse({schemaVersion:1,provenance,coverage,object:reference}); deadline.throwIfAborted();
        await bounded(deadline,()=>io.create(reference,bytes,deadline)); deadline.throwIfAborted(); manifests.push(structuredClone(manifest)); return manifest;
      } catch(error) { failed=true; failure=error; throw error; } finally { active=false; }
    },
    failureReason() { return {failed,error:failure}; },
    /** Capture an explicit immutable selection; close alone does not assert complete coverage. */
    async snapshot(coverage:DatasetCoverage) { check(!active,'Flush in progress'); check(!failed||coverage.state!=='complete','Failed producer cannot assert complete'); return createDatasetSnapshot(provenance,manifests,coverage); },
    close() { check(!active,'Flush in progress'); closed=true; return Object.freeze(structuredClone(manifests)); },
  };
}
