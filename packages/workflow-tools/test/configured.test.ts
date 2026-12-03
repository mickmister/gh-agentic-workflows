import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, copyFile, writeFile, symlink, rm, readFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createConfiguredHostContextFactory} from '../src/host.ts';
import {loadInstalledActionsBinding} from '../src/node-runtime.ts';
import {call} from '../src/cli.ts';
import {createMcpHandler} from '@modelcontextprotocol/server';
import {createMcpServer} from '../src/mcp.ts';
import {createPiTools} from '../src/pi.ts';
import type {ConditionalRecords} from '../src/admission.ts';

const definitionCommit='d'.repeat(40), sourceCommit='c'.repeat(40);
const definitionRepository='owner/definitions';
const dependency={repo:'unchanged',repository:'owner/dependency',commit:'b'.repeat(40)};
const source={repo:'code',repository:'owner/source',commit:sourceCommit,base:'b'.repeat(40)};
const catalog='.github/agent-workflows/catalog.json';
// A bounded Git fixture copies maintained installed code, not a replacement validator/provider.
// No release, model invocation, production checkout or network effect is performed.
test('real configured catalog -> installed validator -> provider transport preserves split pins and recovers directly',async()=>{
  const root=await mkdtemp(join(process.env.HOME!,'installed-witness-'));
  const hosted=join(root,'.github/qrspi-hosted');
  const git=(...args:string[])=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
  try {
    await mkdir(hosted,{recursive:true});
    for(const file of ['workflow-actions.ts','workflow-contract.ts','workflow-provenance.ts','workflow-input.ts','workflow-run.ts','core.ts','execution-policy.ts'])
      await copyFile(resolve('../../.github/qrspi-hosted',file),join(hosted,file));
    await writeFile(join(root,'package.json'),'{"type":"module"}');
    await writeFile(join(root,'.gitignore'),'node_modules/\n');
    await symlink(resolve('../../.github/qrspi-hosted/node_modules'),join(hosted,'node_modules'),'dir');
    git('init','--quiet');git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','--quiet','-m','Installed maintained runtime fixture');
    const release=git('rev-parse','HEAD');
    assert.notEqual(release,definitionCommit);
    const config={repository:'owner/runtime',ref:'release',workspace:{handle:'one',ref:'workspace-ref'},context:{},allowSourceEffects:false,actorId:42,capabilities:['pi-native','execute-tests'],timeoutSeconds:1};
    let posted:any,dispatches=0,cancels=0,attempt=1,foreignActor=false,forbidHistory=false;
    const run=()=>({id:123,run_attempt:attempt,display_title:`Workflow ${posted.requestId} · run`,head_sha:release,head_branch:'release',actor:{id:foreignActor?43:42},event:'workflow_dispatch',created_at:new Date().toISOString(),status:'in_progress'});
    const files=new Map<string,string>();
    const read=async(path:string)=>{
      if(!files.has(path)) files.set(path,await readFile(resolve('../..',path),'utf8'));
      return files.get(path)!;
    };
    const api=async(path:string,method='GET',body?:any)=>{
      if(path.endsWith('/dispatches')) {dispatches++;posted=JSON.parse(body.inputs.request);return;}
      if(path.endsWith('/cancel')) {cancels++;return;}
      if(path.includes('/contents/')) {
        assert(path.startsWith(`/repos/${definitionRepository}/`));assert(path.endsWith(`?ref=${definitionCommit}`));
        const text=await read(path.split('/contents/')[1].split('?')[0]);
        return {encoding:'base64',type:'file',size:Buffer.byteLength(text),content:Buffer.from(text).toString('base64')};
      }
      if(path.includes('/check-runs'))return {check_runs:[]};
      if(path.includes('/commits/')) {assert(path.startsWith('/repos/owner/runtime/'));return {sha:release};}
      if(path.endsWith('/actions/runs/123'))return run();
      if(path.includes('/runs?')) {assert(!forbidHistory,'retained run must not scan 500 newer runs');return {workflow_runs:[run()]};}
      throw Error('Unexpected route '+path);
    };
    let current:any=null,version=0;
    const records:ConditionalRecords={async read(){return current && structuredClone(current);},async replace(id,expected,value){
      if(expected!==(current?.version ?? null))return null;
      current={value:structuredClone(value),version:String(++version)};return structuredClone(current);
    }};
    const factory=async(sources: {repo:string;repository:string;commit:string;base?:string}[]=[source,dependency])=>createConfiguredHostContextFactory({actor:'github:1',workspace:'one',records,
      execution:await loadInstalledActionsBinding({checkout:root,release,config,api}),async authorize(){},
      deploymentConfig:{runtime:{repository:config.repository,commit:release,path:'.github/workflows/workflow-process.yml'},deployment:{repository:definitionRepository,commit:definitionCommit,path:catalog},sources,supportedCapabilities:config.capabilities},
      async readDeployment(pin){return {repository:pin.repository,commit:pin.commit,path:pin.path,type:'file',text:await read(pin.path)};}});
    const input={workspace:'one',key:'stable',workflow:'review-test',input:{assignment:{schemaVersion:2,process:'review',thread:'review',member:'code',task:'Review',acceptanceCriteria:['Safe']},source:{repository:source.repository,commit:sourceCommit,member:'code'},baseCommit:'b'.repeat(40)}};
    const context=await factory();
    const ctx=()=>context('cli',new AbortController().signal);
    const listed=await call(await ctx(),'workflow_list',{workspace:'one'});
    assert.equal((listed.workflows as any[]).length,3,'actual maintained catalog loads');
    await assert.rejects(call(await ctx(),'workflow_run',{...input,input:{...input.input,source:{...input.input.source,commit:'f'.repeat(40)}}}),/provenance/);
    await assert.rejects(call(await ctx(),'workflow_run',{...input,input:{extra:true}}),/inputs/);
    assert.equal(dispatches,0);assert.equal(Boolean(current),false);
    for(const process of ['', 'a'.repeat(41), 'a'.repeat(44), 'UPPER', 'bad/value']) {
      await assert.rejects(call(await ctx(),'workflow_run',{...input,input:{...input.input,assignment:{...input.input.assignment,process}}}),/assignment\/process.*1\.\.40/);
      assert.equal(dispatches,0);assert.equal(Boolean(current),false);
    }
    for(const process of ['a','a'.repeat(40)]) await call(await ctx(),'workflow_validate',{...input,input:{...input.input,assignment:{...input.input.assignment,process}}});
    for(const baseCommit of [undefined,'f'.repeat(40)]) {
      await assert.rejects(call(await ctx(),'workflow_run',{...input,input:{...input.input,baseCommit}}));
      assert.equal(dispatches,0);assert.equal(Boolean(current),false);
    }
    await assert.rejects(call(await ctx(),'workflow_run',{...input,input:{...input.input,base:{...input.input.source,commit:'f'.repeat(40)}}}),/provenance/);
    assert.equal(dispatches,0);assert.equal(Boolean(current),false);
    const missingBase=await factory([{...source,base:undefined},dependency]);
    await assert.rejects(call(await missingBase('missing',new AbortController().signal),'workflow_run',input),/provenance/);
    for(const assignment of [{...input.input.assignment,task:4},{...input.input.assignment,reviewers:4},{...input.input.assignment,unexpected:true},{...input.input.assignment,taskRef:{system:'x'}}]) {
      await assert.rejects(call(await ctx(),'workflow_run',{...input,input:{...input.input,assignment}}),/inputs/);
      assert.equal(dispatches,0);assert.equal(Boolean(current),false);
    }
    const legacy={schemaVersion:1,process:'legacy',bead:'task:1',member:'code',baseCommit:source.commit,task:'Review',acceptanceCriteria:['Safe'],testCommands:[['true']],publishCandidate:false};
    await call(await ctx(),'workflow_validate',{...input,input:{...input.input,assignment:legacy}});
    const pi=createPiTools(context,['workflow_run']);
    let id:string;
    try {id=String((await pi.tools[0].execute('pi',input)).structuredContent!.id);} finally {pi.dispose();}
    assert.equal(dispatches,1);assert.equal(posted.runtime.commit,release);assert.equal(posted.workflow.repository,definitionRepository);
    assert.equal(posted.workflow.commit,definitionCommit);assert.deepEqual(posted.sources,[{member:'code',repository:source.repository,commit:sourceCommit,base:source.base},{member:dependency.repo,repository:dependency.repository,commit:dependency.commit}]);
    const handler=createMcpHandler(()=>createMcpServer(context,['workflow_run']),{legacy:'stateless',responseMode:'auto',keepAliveMs:0});
    try {
      const response=await handler.fetch(new Request('http://fixture/mcp',{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'workflow_run',arguments:input}})}));
      assert.equal(response.status,200);assert.match(await response.text(),new RegExp(id));assert.equal(dispatches,1);
    } finally {await handler.close();}
    await call(await ctx(),'workflow_status',{id});
    assert.deepEqual(current.value.receipt.provider,{repository:config.repository,runId:'123',attempt:1});
    const reordered=await factory([dependency,source]);
    assert.equal((await call(await reordered('normalized',new AbortController().signal),'workflow_run',input)).id,id);
    const changedDependency=await factory([source,{...dependency,commit:'f'.repeat(40)}]);
    await assert.rejects(call(await changedDependency('conflict',new AbortController().signal),'workflow_run',input),/conflict/);
    forbidHistory=true;
    const fresh=await factory();const freshCtx=()=>fresh('reconnected',new AbortController().signal);
    assert.equal((await call(await freshCtx(),'workflow_status',{id})).state,'running');
    await call(await freshCtx(),'workflow_cancel',{id});assert.equal(cancels,1);
    assert.equal(current.value.receipt.state,'running','cancel request is not confirmed cancellation');
    attempt=2;await assert.rejects(call(await freshCtx(),'workflow_status',{id}),/Stale provider attempt/);
    attempt=1;foreignActor=true;await assert.rejects(call(await freshCtx(),'workflow_status',{id}),/receipt/);
    assert.equal(dispatches,1);
  } finally {await rm(root,{recursive:true,force:true});}
});
