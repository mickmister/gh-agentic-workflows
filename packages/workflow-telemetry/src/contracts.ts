import { z } from 'zod';
export const bounds = Object.freeze({ rows: 64, inputBytes: 131072, objectBytes: 262144, rangeBytes: 262144, logicalBytes: 16777216, logicalCalls: 1024, datasetBytes: 4194304, readBytes: 4194304, calls: 4096, rangeConcurrency: 16, resultBytes: 65536, concurrency: 2, batches: 16, deadlineMs: 5000, blockBytes: 1024 });
const id = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/), hash = z.string().regex(/^[a-f0-9]{64}$/);
export const columns = ['traceId','spanId','parentSpanId','name','startTimeUnixNano','endTimeUnixNano','span','resource','scope','provenance'] as const;
export const queryInput = z.strictObject({ run: id, dataset: id, snapshot: hash.optional(), columns: z.array(z.enum(columns)).min(1).max(10), limit: z.number().int().min(1).max(bounds.rows), where: z.strictObject({ traceId: z.string().regex(/^[a-f0-9]{32}$/).optional(), name: z.string().max(200).optional(), startAt: z.string().regex(/^\d{1,20}$/).optional() }).optional() });
export const provenanceSchema = z.strictObject({ run: id, dataset: id, executionId: z.string().min(1).max(200), sourceSha: z.string().regex(/^[a-f0-9]{40}$/), producer: z.literal('ExecutionEvidence') });
export type Provenance = z.infer<typeof provenanceSchema>;
export const coverageSchema = z.strictObject({ state: z.enum(['complete','partial','missing']), expectedSpans: z.number().int().min(0).max(bounds.rows).nullable(), observedSpans: z.number().int().min(0).max(bounds.rows), reason: z.enum(['producer-settled','open-tail','producer-failure','not-observed']) });
export type Coverage = z.infer<typeof coverageSchema>;
export const referenceSchema = z.strictObject({ schemaVersion: z.literal(1), sha256: hash, size: z.number().int().min(12).max(bounds.objectBytes), rows: z.number().int().min(0).max(bounds.rows), blocks: z.array(hash).min(1).max(256) });
export type Reference = z.infer<typeof referenceSchema>;
export const manifestSchema = z.strictObject({ schemaVersion: z.literal(1), provenance: provenanceSchema, coverage: coverageSchema, object: referenceSchema.nullable() }).refine(m => (m.object?.rows ?? 0) === m.coverage.observedSpans && (!m.object || m.object.blocks.length === Math.ceil(m.object.size/bounds.blockBytes)) && (m.coverage.state !== 'missing' || !m.object) && (m.coverage.state !== 'complete' || (m.coverage.expectedSpans === m.coverage.observedSpans && m.coverage.reason === 'producer-settled')), 'Inconsistent manifest');
export type Manifest = z.infer<typeof manifestSchema>;
export const datasetCoverageSchema = coverageSchema.extend({ expectedSpans: z.number().int().min(0).max(bounds.rows*bounds.batches).nullable(), observedSpans: z.number().int().min(0).max(bounds.rows*bounds.batches) });
const snapshotBodySchema = z.strictObject({ schemaVersion: z.literal(1), provenance: provenanceSchema, batches: z.array(manifestSchema).max(bounds.batches), coverage: datasetCoverageSchema }).superRefine((s,ctx)=>{
  const observed=s.batches.reduce((n,b)=>n+b.coverage.observedSpans,0);
  if(observed!==s.coverage.observedSpans || s.batches.some(b=>JSON.stringify(b.provenance)!==JSON.stringify(s.provenance)) ||
    (s.coverage.state==='missing' && s.batches.length!==0) ||
    (s.coverage.state==='complete' && (s.coverage.expectedSpans!==observed || s.coverage.reason!=='producer-settled' || s.batches.some(b=>b.coverage.state==='missing'))) ||
    s.batches.reduce((n,b)=>n+(b.object?.size??0),0)>bounds.datasetBytes)
    ctx.addIssue({code:'custom',message:'Inconsistent dataset snapshot'});
});
export const datasetSnapshotSchema = snapshotBodySchema.safeExtend({sha256:hash});
export type DatasetSnapshot = z.infer<typeof datasetSnapshotSchema>;
export type DatasetCoverage = z.infer<typeof datasetCoverageSchema>;
function freeze<T>(value:T):T { if(value && typeof value==='object') {Object.freeze(value);for(const v of Object.values(value)) freeze(v);}return value; }
/** Snapshot identity hashes the normalized JSON body (schema property order), not caller serialization.
 * Coverage is a trusted dataset assertion, never inferred from individually complete batches. */
export async function createDatasetSnapshot(provenance:Provenance,batches:readonly Manifest[],coverage:DatasetCoverage):Promise<DatasetSnapshot> {
  const body=snapshotBodySchema.parse({schemaVersion:1,provenance,batches,coverage});
  return freeze({...body,sha256:await digest(new TextEncoder().encode(JSON.stringify(body)).buffer)});
}
export async function validateDatasetSnapshot(raw:unknown):Promise<DatasetSnapshot> {
  const s=datasetSnapshotSchema.parse(raw), expected=await createDatasetSnapshot(s.provenance,s.batches,s.coverage);
  check(s.sha256===expected.sha256,'Snapshot integrity mismatch');return expected;
}
export const queryOutput = z.strictObject({ rows: z.array(z.record(z.string(),z.json())).max(bounds.rows), coverage: datasetCoverageSchema, reference: referenceSchema.nullable(), snapshot: datasetSnapshotSchema, metrics: z.strictObject({ readBytes: z.number(), rangeCalls: z.number(), logicalBytes:z.number(), logicalCalls:z.number(), scannedRows: z.number(), elapsedMs: z.number() }) });
export type Result = z.infer<typeof queryOutput>;
export interface Invocation { actor: string; callId: string; signal: AbortSignal }
export interface QueryBinding {
  /** Authorize actor/run/dataset AND optional immutable snapshot before any object I/O.
   * Undefined snapshot selects the latest authorized snapshot at resolution time. */
  resolve(actor: string, run: string, dataset: string, signal: AbortSignal, snapshot?:string): Promise<DatasetSnapshot>;
  read(reference: Reference, start: number, endExclusive: number, signal: AbortSignal): Promise<ArrayBuffer>;
}
export function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
export const byteSize = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
export async function digest(bytes: ArrayBuffer): Promise<string> { return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)), n => n.toString(16).padStart(2,'0')).join(''); }
/** Bound caller latency even if an injected adapter violates its cancellation contract.
 * Such an adapter can still have uncertain remote effects; never infer rollback. */
export async function bounded<T>(signal:AbortSignal,operation:()=>Promise<T>):Promise<T> {
  signal.throwIfAborted(); let cancel:()=>void=()=>{};
  const aborted=new Promise<never>((_,reject)=>{cancel=()=>reject(signal.reason);signal.addEventListener('abort',cancel,{once:true});});
  try {return await Promise.race([operation(),aborted]);} finally {signal.removeEventListener('abort',cancel);}
}
