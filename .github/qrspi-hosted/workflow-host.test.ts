import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {prepareHosted,executeHosted} from './workflow-host.ts';

test('common hosted binding validates pinned resources and shares one deadline across execution and finalization',async()=>{
  const root=await mkdtemp(join(tmpdir(),'hosted-binding-'));
  const git=(...args:string[])=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
  try {
    await mkdir(join(root,'.github/agent-workflows'),{recursive:true});
    await writeFile(join(root,'.github/agent-workflows/probe.ts'),`import {executionTimeoutMs} from ${JSON.stringify(new URL('./execution-policy.ts',import.meta.url).href)};
export async function run({request}){const execution=executionTimeoutMs();await new Promise(ok=>setTimeout(ok,40));const finalization=executionTimeoutMs();if(request.inputs.expire)await new Promise(ok=>setTimeout(ok,1000));return {execution,finalization};}`);
    await writeFile(join(root,'.github/agent-workflows/probe.yml'),`schema_version: '1.0'
x-host:
  module: .github/agent-workflows/probe.ts
  capabilities: [execute-tests]
  inputSchema: {type: object, additionalProperties: false, required: [assignment], properties: {assignment: {type: string}, expire: {type: boolean}}}
workflow: {id: arbitrary-probe, name: Probe}
steps: []
`);
    git('init','--quiet');git('-c','user.name=Fixture','-c','user.email=fixture@example.test','add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','--quiet','-m','Fixture');
    const request={schemaVersion:1,requestId:'hosted-probe',mode:'workflow',workflow:{repository:'owner/engine',commit:git('rev-parse','HEAD'),path:'.github/agent-workflows/probe.yml'},workspace:{handle:'fixture',ref:'ws-'+'b'.repeat(32)},sources:[],inputs:{assignment:'Inspect'},policy:{capabilities:['execute-tests'],timeoutSeconds:1}};
    const prepare=(input:unknown=request)=>prepareHosted(input,root,'owner/engine',['execute-tests']);
    const prepared=await prepare();
    for(const invalid of [{...request,inputs:{assignment:2}},{...request,policy:{...request.policy,capabilities:[]}},{...request,workflow:{...request.workflow,repository:'foreign/engine'}}]) await assert.rejects(prepare(invalid));
    const result=await executeHosted(prepared);
    assert(result.execution>0 && result.execution<=1000);assert(result.finalization<result.execution);assert.equal(process.env.WORKFLOW_EXECUTION_DEADLINE,undefined);
    await assert.rejects(executeHosted(await prepare({...request,inputs:{assignment:'Inspect',expire:true}})),/execution deadline exceeded/);
    assert.equal(process.env.WORKFLOW_EXECUTION_DEADLINE,undefined);
    await writeFile(join(root,'.github/agent-workflows/probe.ts'),'throw Error("dirty code")');
    await assert.rejects(prepare(),/tracked edits/);
  } finally {await rm(root,{recursive:true,force:true});}
});

test('split executor reads pinned definition/opaque closure but executes only installed binding code',async()=>{
  const root=await mkdtemp(join(process.env.HOME!,'split-hosted-'));
  const git=(...args:string[])=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
  try {
    await mkdir(join(root,'.github/agent-workflows'),{recursive:true});
    await writeFile(join(root,'.github/agent-workflows/probe.ts'),`export async function run({request,definition,resources}) {return {source:request.sources[0],definition,resources};}`);
    await writeFile(join(root,'package.json'),'{"type":"module"}');
    git('init','--quiet');git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','--quiet','-m','Installed binding');
    const release=git('rev-parse','HEAD'),commit='e'.repeat(40);
    const definition=`schema_version: '1.0'
workflow: {id: split-fixture, name: Split}
x-host:
  module: .github/agent-workflows/probe.ts
  moduleSource: runtime
  capabilities: []
  inputSchema: {type: object}
x-portable: {files: [workflows/split/prompt.md]}
steps: []
`;
    const request={schemaVersion:1,requestId:'split',mode:'workflow',runtime:{repository:'owner/runtime',commit:release,path:'.github/workflows/workflow-process.yml'},workflow:{repository:'owner/definition',commit,path:'workflows/split/graph.yml'},workspace:{handle:'fixture',ref:'workspace-ref'},sources:[{member:'code',repository:'owner/code',commit:'c'.repeat(40)}],inputs:{source:{member:'code',repository:'owner/code',commit:'c'.repeat(40)}},policy:{capabilities:[],timeoutSeconds:1}};
    const reads:string[]=[];
    const read=async(pin:any)=>{
      assert.equal(pin.repository,request.workflow.repository);assert.equal(pin.commit,commit);reads.push(pin.path);
      if(pin.path.endsWith('catalog.json'))return JSON.stringify([{path:request.workflow.path}]);
      if(pin.path===request.workflow.path)return definition;
      if(pin.path==='workflows/split/prompt.md')return 'Pinned developer prose';
      throw Error('Unexpected resource');
    };
    const prepared=await prepareHosted(request,root,'owner/runtime',[],read);
    const result=await executeHosted(prepared);
    assert.equal(result.definition,definition);assert.deepEqual(result.source,request.sources[0]);
    assert.deepEqual(result.resources,[{path:'workflows/split/prompt.md',text:'Pinned developer prose'}]);
    assert.deepEqual(reads,['.github/agent-workflows/catalog.json',request.workflow.path,'workflows/split/prompt.md']);
    await assert.rejects(prepareHosted({...request,inputs:{source:{...request.sources[0],commit:'f'.repeat(40)}}},root,'owner/runtime',[],read),/provenance/);
    await assert.rejects(prepareHosted(request,root,'owner/runtime',[],async pin=>pin.path===request.workflow.path?definition.replace('moduleSource: runtime','moduleSource: definition'):read(pin)),/installed runtime binding/);
    await assert.rejects(prepareHosted(request,root,'owner/runtime',[],async pin=>pin.path===request.workflow.path?definition.replace('workflows/split/prompt.md','elsewhere/secret'):read(pin)),/Escaping/);
  } finally {await rm(root,{recursive:true,force:true});}
});
