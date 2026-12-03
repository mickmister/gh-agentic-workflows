import { z } from 'zod';
export const bounds = Object.freeze({ rows: 64, inputBytes: 131072, objectBytes: 262144, rangeBytes: 16384, readBytes: 1048576, calls: 256, resultBytes: 65536, concurrency: 2, batches: 16, deadlineMs: 5000, blockBytes: 1024 });
const id = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/), hash = z.string().regex(/^[a-f0-9]{64}$/);
export const columns = ['traceId','spanId','parentSpanId','name','startTimeUnixNano','endTimeUnixNano','span','resource','scope','provenance'] as const;
export const queryInput = z.strictObject({ run: id, dataset: id, columns: z.array(z.enum(columns)).min(1).max(10), limit: z.number().int().min(1).max(bounds.rows), where: z.strictObject({ traceId: z.string().regex(/^[a-f0-9]{32}$/).optional(), name: z.string().max(200).optional(), startAt: z.string().regex(/^\d{1,20}$/).optional() }).optional() });
export const provenanceSchema = z.strictObject({ run: id, dataset: id, executionId: z.string().min(1).max(200), sourceSha: z.string().regex(/^[a-f0-9]{40}$/), producer: z.literal('ExecutionEvidence') });
export type Provenance = z.infer<typeof provenanceSchema>;
export const coverageSchema = z.strictObject({ state: z.enum(['complete','partial','missing']), expectedSpans: z.number().int().min(0).max(bounds.rows).nullable(), observedSpans: z.number().int().min(0).max(bounds.rows), reason: z.enum(['producer-settled','open-tail','producer-failure','not-observed']) });
export type Coverage = z.infer<typeof coverageSchema>;
export const referenceSchema = z.strictObject({ schemaVersion: z.literal(1), sha256: hash, size: z.number().int().min(12).max(bounds.objectBytes), rows: z.number().int().min(0).max(bounds.rows), blocks: z.array(hash).min(1).max(256) });
export type Reference = z.infer<typeof referenceSchema>;
export const manifestSchema = z.strictObject({ schemaVersion: z.literal(1), provenance: provenanceSchema, coverage: coverageSchema, object: referenceSchema.nullable() }).refine(m => (m.object?.rows ?? 0) === m.coverage.observedSpans && (!m.object || m.object.blocks.length === Math.ceil(m.object.size/bounds.blockBytes)) && (m.coverage.state !== 'missing' || !m.object) && (m.coverage.state !== 'complete' || (m.coverage.expectedSpans === m.coverage.observedSpans && m.coverage.reason === 'producer-settled')), 'Inconsistent manifest');
export type Manifest = z.infer<typeof manifestSchema>;
export const queryOutput = z.strictObject({ rows: z.array(z.record(z.string(),z.json())).max(bounds.rows), coverage: coverageSchema, reference: referenceSchema.nullable(), metrics: z.strictObject({ readBytes: z.number(), rangeCalls: z.number(), scannedRows: z.number(), elapsedMs: z.number() }) });
export type Result = z.infer<typeof queryOutput>;
export interface Invocation { actor: string; callId: string; signal: AbortSignal }
export interface QueryBinding {
  resolve(actor: string, run: string, dataset: string, signal: AbortSignal): Promise<Manifest>;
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
