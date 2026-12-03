import { z } from 'zod';
import { bounds, byteSize, check, provenanceSchema, type Provenance } from './contracts.js';
const integer = z.string().regex(/^-?\d{1,20}$/).refine(s => BigInt(s) >= -(1n<<63n) && BigInt(s) < (1n<<64n));
const nano = z.string().regex(/^\d{1,20}$/).refine(s => BigInt(s) < (1n<<64n));
type Value = {stringValue:string}|{boolValue:boolean}|{intValue:string}|{doubleValue:number}|{bytesValue:string}|{arrayValue:{values:Value[]}}|{kvlistValue:{values:{key:string;value:Value}[]}};
const value: z.ZodType<Value> = z.lazy(() => z.union([z.strictObject({stringValue:z.string()}),z.strictObject({boolValue:z.boolean()}),z.strictObject({intValue:integer}),z.strictObject({doubleValue:z.number().finite()}),z.strictObject({bytesValue:z.string()}),z.strictObject({arrayValue:z.strictObject({values:z.array(value)})}),z.strictObject({kvlistValue:z.strictObject({values:z.array(z.strictObject({key:z.string(),value}))})})]));
const metadata = z.object({attributes:z.array(z.strictObject({key:z.string(),value})).optional(),droppedAttributesCount:z.number().int().nonnegative().optional()}).passthrough();
const span = metadata.extend({traceId:z.string().regex(/^[a-f0-9]{32}$/),spanId:z.string().regex(/^[a-f0-9]{16}$/),parentSpanId:z.string().regex(/^[a-f0-9]{16}$/).optional(),name:z.string().max(200),startTimeUnixNano:nano,endTimeUnixNano:nano,status:z.object({code:z.number().int().min(0).max(2),message:z.string().optional()}).passthrough().optional(),events:z.array(metadata.extend({timeUnixNano:nano,name:z.string()})).optional(),links:z.array(metadata.extend({traceId:z.string().regex(/^[a-f0-9]{32}$/),spanId:z.string().regex(/^[a-f0-9]{16}$/)})).optional()}).refine(s=>BigInt(s.endTimeUnixNano)>=BigInt(s.startTimeUnixNano));
const envelope = z.strictObject({resourceSpans:z.array(z.object({resource:metadata.optional(),schemaUrl:z.string().optional(),scopeSpans:z.array(z.object({scope:metadata.extend({name:z.string().optional(),version:z.string().optional()}).optional(),schemaUrl:z.string().optional(),spans:z.array(span)}).passthrough())}).passthrough())});
function jsonSafe(input:unknown,depth=0):void {
  check(depth<=24,'OTLP nesting bound');
  if(typeof input==='number') check(Number.isFinite(input)&&(!Number.isInteger(input)||Number.isSafeInteger(input)),'Unsafe numeric precision');
  else if(input!==null&&typeof input==='object') { check(Array.isArray(input)||Object.getPrototypeOf(input)===Object.prototype,'Non-JSON object'); for(const v of Object.values(input)) jsonSafe(v,depth+1); }
  else check(['string','boolean'].includes(typeof input)||input===null,'Non-JSON value');
}
export function normalize(input:unknown,provenance:Provenance):Record<string,string>[] {
  provenance=provenanceSchema.parse(provenance); jsonSafe(input); check(byteSize(input)<=bounds.inputBytes,'OTLP input byte bound');
  const payload=envelope.parse(input), rows:Record<string,string>[]=[];
  for(const r of payload.resourceSpans) for(const s of r.scopeSpans) for(const p of s.spans) {
    check(rows.length<bounds.rows,'OTLP row bound');
    rows.push({traceId:p.traceId,spanId:p.spanId,parentSpanId:p.parentSpanId??'',name:p.name,startTimeUnixNano:p.startTimeUnixNano,endTimeUnixNano:p.endTimeUnixNano,span:JSON.stringify(p),resource:JSON.stringify({resource:r.resource??null,schemaUrl:r.schemaUrl??null}),scope:JSON.stringify({scope:s.scope??null,schemaUrl:s.schemaUrl??null}),provenance:JSON.stringify(provenance)});
  }
  return rows;
}
