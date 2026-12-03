import { createDefineWrapperWithContext,RpcFunctionsCollectorBase } from 'devframe/rpc';
import { queryInput,queryOutput,type Invocation,type Result } from './contracts.js';
export interface TelemetryInvocation extends Invocation { query(input:unknown,context:Invocation):Promise<Result> }
const define=createDefineWrapperWithContext<TelemetryInvocation>();
export const definitions=[define({name:'workflow_telemetry_query',type:'query',args:[queryInput] as const,returns:queryOutput,
  agent:{title:'Query workflow telemetry',description:'Bounded authorized spans. Missing coverage is unknown, not zero usage or approval.',safety:'read'},
  setup(context) {return {async handler(input:unknown) {context.signal.throwIfAborted();return queryOutput.parse(await context.query(queryInput.parse(input),context));}};},
})] as const;
export async function invoke(context:TelemetryInvocation,input:unknown):Promise<Result> {
  const collector=new RpcFunctionsCollectorBase<Record<string,(input:unknown)=>Promise<unknown>>,TelemetryInvocation>(context);
  collector.register(definitions[0]); return queryOutput.parse(await(await collector.getHandler(definitions[0].name))(input));
}
