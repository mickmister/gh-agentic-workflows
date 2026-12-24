import { fileURLToPath } from 'node:url';
import { object } from '../../../packages/workflow-runtime/src/execution-contract.ts';
import { assert } from "../../../packages/workflow-runtime/src/validation.ts";
import { dispatch, operations, type Host } from '../../../packages/workflow-runtime/src/workflow-operation.ts';
import { configuredHost } from './workflow-cli.ts';
import {reviewPublicationTool} from '../../../agent-workflows/qrspi/helpers/review-publication.ts';

// Deliberately bounded MCP stdio server. No HTTP, auth broker, sessions store,
// background execution or MCP cancellation-to-provider translation.
export const protocolVersion = '2024-11-05';
const fields = {schemaVersion:{const:1},operationId:{type:'string',minLength:1,maxLength:4096},operation:{enum:operations},name:{enum:operations},workflow:{type:'object'},request:{type:'object'},runtime:{type:'string',minLength:1},task:{type:'string',minLength:1},runId:{type:'string',pattern:'^[a-f0-9]{64}$'},timeoutSeconds:{type:'number',minimum:0,maximum:86400}};
const extras = {list:[],describe:['name'],validate:['request'],run:['runtime','request'],task:['task'],status:['runId'],inspect:['runId'],evidence:['runId'],cancel:['runId'],wait:['runId','timeoutSeconds']};

export const tool = {
  name:'workflow_operation', description:'Private host workflow operations v1. Exact pinned explicit requests only. list reports configured support; no chooser/browser/Docker/Actions. run is foreground; wait only observes; cancel requests provider cancellation, not confirmation. inspect may contain private evidence. No methodology approval.',
   inputSchema:{type:'object',oneOf:[...operations.map(name=>{
    const keys = ['schemaVersion','operationId','operation',...extras[name]];

    return {type:'object',additionalProperties:false,required:keys,properties:{...Object.fromEntries(keys.map(k=>[k,fields[k as keyof typeof fields]])),operation:{const:name}}};
  }),{type:'object',additionalProperties:false,required:['schemaVersion','operationId','operation','workflow'],properties:{schemaVersion:fields.schemaVersion,operationId:fields.operationId,operation:{const:'describe'},workflow:fields.workflow}}]}
};

export async function mcp(message: any, host: Host): Promise<unknown> {
  const id = typeof message?.id === 'string' || (typeof message?.id === 'number' && Number.isSafeInteger(message.id)) ? message.id : null;
  const error = (code: number, text: string) => ({jsonrpc:'2.0',id,error:{code,message:text}});

  try { object(message,['jsonrpc','id','method','params'],['jsonrpc','method']); assert(message.jsonrpc === '2.0' && typeof message.method === 'string','Invalid JSON-RPC'); }
  catch { return error(-32600,'Invalid request'); }

  if(!Object.hasOwn(message,'id')) {
    // MCP cancellation is only a transport notification, NOT provider cancel.
    return undefined;
  }

  if(id === null) return error(-32600,'Invalid request ID');

  try {
    let result: unknown;

    switch(message.method) {
      case 'initialize':
        object(message.params,['protocolVersion','capabilities','clientInfo']);
        assert(message.params.protocolVersion === protocolVersion,'Unsupported MCP protocol version');
        result={protocolVersion,capabilities:{tools:{listChanged:false}},serverInfo:{name:'pinned-workflow-operations',version:'1.0.0'}}; break;
      case 'ping': object(message.params ?? {},[]); result={}; break;
      case 'tools/list': object(message.params ?? {},[]); result={tools:[tool,...(host.publishReview?[reviewPublicationTool]:[])]}; break;

      case 'tools/call': {
        object(message.params,['name','arguments']);

        if(message.params.name===reviewPublicationTool.name && host.publishReview){
          try {const outcome=await host.publishReview(message.params.arguments);

            result={content:[{type:'text',text:JSON.stringify(outcome)}],isError:false};}
          catch {result={content:[{type:'text',text:'Publication failed or uncertain. Inspect the retained request before retry; do not allocate replacement identity.'}],isError:true};}

          break;
        }

        if(message.params.name !== tool.name) return error(-32602,'Unknown tool');

        const outcome = await dispatch(message.params.arguments,host);

        result={content:[{type:'text',text:JSON.stringify(outcome)}],isError:!outcome.ok}; break;
      }

      default: return error(-32601,'Method not supported');
    }

    return {jsonrpc:'2.0',id,result};
  } catch { return error(-32602,'Invalid parameters'); }
}

export async function main(args: string[]) {
  const controller = new AbortController();
  const onInt = () => controller.abort('SIGINT'), onTerm = () => controller.abort('SIGTERM');

  process.on('SIGINT',onInt); process.on('SIGTERM',onTerm);

  try {
    const host = await configuredHost(args,controller.signal);

    // Bounded line framing without readline's unbounded pending line allocation.
    process.stdin.setEncoding('utf8');
    let pending='';

    for await (const chunk of process.stdin) {
      pending += chunk.toString();
      let end: number;

      while((end=pending.indexOf('\n')) >= 0) {
        const line=pending.slice(0,end);

        pending=pending.slice(end+1);
        assert(Buffer.byteLength(line)<=128000,'MCP frame too large');
        let message: unknown;

        try { message=JSON.parse(line); } catch {
          console.log(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}})); continue;
        }

        const response = await mcp(message,host);

        if(response !== undefined) console.log(JSON.stringify(response));
      }

      assert(Buffer.byteLength(pending)<=128000,'MCP frame too large');
    }

    assert(!pending.trim(),'MCP requires newline-delimited JSON');
  } finally { process.removeListener('SIGINT',onInt); process.removeListener('SIGTERM',onTerm); }
}

if(process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).catch(()=>{
  console.error('MCP host configuration, framing or input failure'); process.exitCode=1;
});
