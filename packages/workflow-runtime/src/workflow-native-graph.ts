// Authorization walk only. Spec Kit evaluates every expression and schedules all work.
import { assert } from "./validation.ts";
import { object, path, text } from './execution-contract.ts';
import { nativeConfiguration, type NativeAuthority } from './workflow-native.ts';
export function authorizeNativeGraph(graph:any, files:{path:string;content:string}[], capabilities:string[], authority?:NativeAuthority) {
  const selections=graph['x-portable'].native;
  assert(selections && typeof selections==='object' && !Array.isArray(selections),'Invalid native selections');
  const manifest:Record<string,unknown>=Object.create(null);
  for(const [id,selection] of Object.entries(selections)) {
    path(id);
    object(selection,['cwd','config','mcp','writable'],['cwd','config']);
    assert(capabilities.includes('pi-native'),'Unauthorized pi-native adapter');
    manifest[id]=nativeConfiguration(selection,files,authority);
  }
  const configs=Object.values(manifest) as ReturnType<typeof nativeConfiguration>[];
  const immutable=new Set(configs.flatMap(c=>[c.config,c.mcpPath,...c.skills]).filter(Boolean));
  assert(configs.every(c=>c.writable.every(name=>!immutable.has(name))), 'Source edits cannot change selected native configuration');
  const ids=new Set<string>();
  const visit=(steps:any[],depth=0)=>{
    assert(Array.isArray(steps) && steps.length<=32 && depth<=8,'Invalid native steps');
    for(const step of steps) {
      path(step.id); assert(!ids.has(step.id),'Duplicate step'); ids.add(step.id);
      assert(ids.size<=128,'Too many native steps');
      switch(step.type) {
        case 'prompt': {
          object(step,['id','type','integration','prompt','model','capture','capture_max_bytes','timeout'],['id','type','integration','prompt','capture','capture_max_bytes','timeout']);
          assert(step.integration==='pi' && step.capture===true && step.capture_max_bytes===16384,'Native prompts require private bounded Pi capture');
          assert(typeof step.prompt==='string' && step.prompt.length<=64000,'Invalid native prompt');
          if(step.model!==undefined) text(step.model);
          const header=/^@native:([^:\n]+):([^\n]+)\n/.exec(step.prompt);
          assert(header && Object.hasOwn(manifest,header[1]),'Native prompt must select declared configuration');
          break;
        }
        case 'shell':
          object(step,['id','type','run','strict','output_format','timeout'],['id','type','run','strict','timeout']);
          assert(capabilities.includes('execute-tests'),'Unauthorized test capability');
          // No shell fragments, interpolated paths or arbitrary executable discovery.
          assert(typeof step.run==='string','Invalid native test command');
          const match=/^"\$WORKFLOW_CAPABILITY" test ([\w./-]+)$/.exec(step.run);
          assert(match,'Only the isolated test capability is supported'); path(match[1]);
          assert(files.some(f=>f.path===match[1]),'Capability resource not declared');
          assert(step.strict===true,'Test capability requires strict failure');
          break;
        case 'fan-out':
          object(step,['id','type','items','max_concurrency','step']);
          assert(Number.isInteger(step.max_concurrency) && step.max_concurrency>0 && step.max_concurrency<=4,'Invalid fanout');
          visit([step.step],depth+1); break;
        case 'fan-in': object(step,['id','type','wait_for','output'],['id','type','wait_for']); break;
        case 'if':
          object(step,['id','type','condition','then','else'],['id','type','condition','then']);
          visit(step.then,depth+1); if(step.else) visit(step.else,depth+1); break;
        case 'while': case 'do-while':
          object(step,['id','type','condition','max_iterations','steps']);
          assert(Number.isInteger(step.max_iterations) && step.max_iterations>0 && step.max_iterations<=16,'Invalid loop bound');
          visit(step.steps,depth+1); break;
        default: throw Error('Unsupported native step capability: '+step.type);
      }
      if(['prompt','shell'].includes(step.type)) assert(Number.isInteger(step.timeout) && step.timeout>0,'Invalid native timeout');
    }
  };
  visit(graph.steps);
  return manifest;
}
