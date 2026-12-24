import { randomBytes } from 'node:crypto';
import { mkdirSync, appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

export type Span = { traceId: string; spanId: string; parentSpanId?: string; name: string; kind: number;
  startTimeUnixNano: string; endTimeUnixNano: string; attributes: unknown[]; status: { code: number } };
export const nano = () => (BigInt(Date.now()) * 1_000_000n).toString();
export class Trace {
  spans: Span[] = [];
  milestones: Record<string, number> = {};
  readonly traceId: string;
  readonly rootId: string;
  readonly origin: number;
  readonly directory: string;
  readonly service: string;
  constructor(directory: string, service: string, options: {traceId?: string; rootId?: string; origin?: number} = {}) {
    this.directory=directory;this.service=service;
    mkdirSync(directory, {recursive: true, mode: 0o700});
    this.traceId = options.traceId ?? randomBytes(16).toString('hex');
    this.rootId = options.rootId ?? randomBytes(8).toString('hex');
    this.origin = options.origin ?? Date.now();
  }
  event(kind: string, data: object) {
    appendFileSync(join(this.directory, 'events.jsonl'), JSON.stringify({time: new Date().toISOString(), kind, ...data})+'\n', {mode: 0o600});
  }
  milestone(name: string) { this.milestones[name] = Date.now()-this.origin; this.event('milestone', {name, elapsedMs: this.milestones[name]}); }
  interval(name: string, start: number, end: number, attributes: Record<string,string|number|boolean> = {}) {
    if(!Number.isFinite(start)||end<start)throw new Error('Invalid observed interval');

    const span:Span={traceId:this.traceId,spanId:randomBytes(8).toString('hex'),parentSpanId:this.rootId,name,kind:1,
      startTimeUnixNano:(BigInt(Math.trunc(start))*1_000_000n).toString(),endTimeUnixNano:(BigInt(Math.trunc(end))*1_000_000n).toString(),
      attributes:Object.entries(attributes).map(([key,value])=>({key,value:typeof value==='string'?{stringValue:value}:typeof value==='boolean'?{boolValue:value}:{doubleValue:value}})),status:{code:1}};

    this.spans.push(span);

    return span;
  }
  begin(name: string, attributes: Record<string, string|number|boolean> = {}, parent = this.rootId) {
    const startTimeUnixNano = nano(), started = performance.now(), spanId = randomBytes(8).toString('hex');
    let ended = false;

    this.event('started', {name, spanId, parent});

    return {spanId, end: (error?: unknown, extra: Record<string, string|number|boolean> = {}) => {
      if (ended) throw new Error('Span ended twice');

        ended = true;
      const durationMs = performance.now()-started;
      const span: Span = {traceId: this.traceId, spanId, parentSpanId: parent, name, kind: 1, startTimeUnixNano, endTimeUnixNano: nano(),
        attributes: Object.entries({...attributes, ...extra, 'duration.ms': durationMs}).map(([key,value])=>({key,value: typeof value==='string'?{stringValue:value}:typeof value==='boolean'?{boolValue:value}:{doubleValue:value}})),
        status:{code:error?2:1}};

      this.spans.push(span); this.event('finished', {name, spanId, durationMs, failed:Boolean(error)});

        return durationMs;
    }};
  }
  async measure<T>(name: string, fn: (spanId: string)=>Promise<T>, attributes: Record<string,string|number|boolean> = {}) {
    const span = this.begin(name,attributes); let error: unknown;

    try { return await fn(span.spanId); } catch(e) { error=e;

      throw e; } finally {span.end(error);}
  }
  payload(spans = this.spans) { return {resourceSpans:[{resource:{attributes:[{key:'service.name',value:{stringValue:this.service}}]},scopeSpans:[{scope:{name:'portable-nix-runner',version:'1'},spans}]}]}; }
  save() { writeFileSync(join(this.directory,'spans.otlp.json'),JSON.stringify(this.payload()),{mode:0o600}); }
  async export(endpoint: string) {
    const response=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(this.payload()),signal:AbortSignal.timeout(15000)});

    if(!response.ok) throw new Error(`OTLP export failed: ${response.status} ${await response.text()}`);

    const body=await response.json() as any;

    if(Number(body.partialSuccess?.rejectedSpans ?? 0)>0) throw new Error('Collector rejected spans');
  }
}
