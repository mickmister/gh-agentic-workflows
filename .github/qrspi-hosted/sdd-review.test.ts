import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,chmod,rm,access} from 'node:fs/promises';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:http';
import {command} from '../../runner/src/process.ts';
import {protocol} from './documents.ts';
import {configurePi} from './pi.ts';
import {inspectFeedback,stageResult,type Checkpoint} from '../agent-workflows/sdd/checkpoint.ts';
import {run} from '../agent-workflows/sdd/host.ts';
import {claimPrivateRecord} from './private-claim.ts';
import {PrivateStore} from './storage.ts';
assert.equal(typeof run,'function'); // Include workflow-owned bindings in typechecking.

test('competing human continuations use provider conditional create, not preflight writes',async()=>{
  let claimed=false,requests=0;
  const server=createServer(async(req,res)=>{
    requests++;assert.equal(req.method,'PUT');assert.equal(req.headers['if-none-match'],'*');
    const conflict=claimed;claimed=true;for await(const _ of req){}
    if(conflict)res.writeHead(412,{'content-type':'application/xml'}).end('<Error><Code>PreconditionFailed</Code></Error>');
    else res.writeHead(200,{etag:'"claim"'}).end();
  });
  await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));
  const store=new PrivateStore({S3_CACHE_URL:`http://127.0.0.1:${(server.address() as any).port}`,S3_CACHE_BUCKET:'test',S3_CACHE_ACCESS_KEY_ID:'test',S3_CACHE_SECRET_ACCESS_KEY:'test',S3_CACHE_PATH_STYLE:'true'});
  try{
    const results=await Promise.allSettled([1,2].map(id=>claimPrivateRecord(store,'sdd/test/continuation-claim.json',{id},AbortSignal.timeout(5000))));
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(requests,2);
  }finally{store.client.destroy();await new Promise<void>(ok=>server.close(()=>ok()));}
});

test('SDD feedback validates production pins and authority while preserving every feedback field',async t=>{
  if(!process.env.GITHUB_ULTIMATE_ROOT)return t.skip('Explicit production protocol checkout required');
  const p=await protocol(process.env.GITHUB_ULTIMATE_ROOT),texts=new Map<string,string>();
  const save=(resource:string,value:any)=>{const text=typeof value==='string'?value:JSON.stringify(value);texts.set(resource,text);
    return {resource,version_kind:'git-blob' as const,version:createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0${text}`).digest('hex'),snapshot:'a'.repeat(40)};};
  const artifact=save('threads/task-test/spec.md','# Existing specification');
  const formValue={format:'standard',id:'sdd_clarification',task_id:'task-test',title:'Scope',questions:[
    {type:'choices',id:'scope',title:'Which scope?',choices:[{id:'small',label:'Small',description:'One repository',prosAndCons:{pros:['Bounded'],cons:['Partial']}}]},
    {type:'textarea',id:'additional_notes',title:'Notes'}]};
  const form=save('review-requests/sdd-test/forms/sdd_clarification.json',formValue);
  const request={kind:'review-request',schema_version:1,request_id:'sdd-test',revision_id:'one',workspace:'test',bead_id:'task-test',related_beads:[],thread:'threads/task-test',
    title:'Trial',purpose:'Clarify',question:'Scope?',status:'published',change_kind:'proposal',members:[
      {id:'spec',label:'Specification',kind:'document',target:artifact},{id:'questions',label:'Clarification',kind:'form',bead_id:'task-test',form_id:'sdd_clarification',dsl:form}]};
  const review=save('review-requests/sdd-test/request.json',request);
  const cp:Checkpoint={schemaVersion:1,workspace:'test',workspaceRef:'stable',engine:'b'.repeat(40),topic:'Brownfield trial',bead:'task-test',requestId:'sdd-test',review,form,artifact,link:'https://example.invalid',specification:'# Existing specification'};
  const response:any={kind:'review-response',schema_version:1,transport:'workspace-resources',id:'human-one',request:{id:'sdd-test',version:review.version,snapshot:review.snapshot},
    reviewer:'github:123',intent:'feedback',comments:[{id:'note',member_id:'spec',text:'Keep it bounded'}],progress:[],forms:[
      {member_id:'questions',bead_id:'task-test',form_id:'sdd_clarification',dsl:form,intent:'discussion',answers:{scope:{small:true},scope_small_more_info:'Only after review',
        scope_other_more_info:'Do not discard unselected notes',scope_more_info:'One repo',additional_notes:'No implementation yet',next_instruction:'Discuss conditions'}}]};
  let responsePin=save('review-requests/sdd-test/responses/human-one.json',response);
  const ports={read:async(pin:any)=>texts.get(pin.resource)!,protocol:p,workspace:'test',workspaceRef:'stable',engine:cp.engine,reviewers:['github:123']};
  const actual=await inspectFeedback(cp,responsePin,ports);
  assert.deepEqual(actual.response,p.parseReviewArtifact(JSON.stringify(response)));
  assert.equal(actual.response.forms[0].answers.next_instruction,'Discuss conditions');
  await assert.rejects(inspectFeedback(cp,responsePin,{...ports,reviewers:['github:456']}),/unauthorized/);
  await assert.rejects(inspectFeedback(cp,responsePin,{...ports,engine:'c'.repeat(40)}),/binding/);
  for(const mutate of [()=>response.kind='review-draft',()=>{response.kind='review-response';response.request.version='0'.repeat(40);},
    ()=>{response.request.version=review.version;response.request.snapshot='0'.repeat(40);},()=>{response.request.snapshot=review.snapshot;response.forms=[];}]) {
    mutate();responsePin=save(responsePin.resource,response);await assert.rejects(inspectFeedback(cp,responsePin,ports));
  }
  texts.set(artifact.resource,'# Changed after review');
  await assert.rejects(inspectFeedback(cp,responsePin,ports),/Pinned bytes/);
  assert.throws(()=>stageResult('specify',{specification:'Spec',form:{...formValue,questions:[{type:'choices',id:'x',title:'X',choices:[{id:'a',label:'A'}]}]}},p,'task-test'),/tradeoffs/);
  assert.equal(stageResult('reconcile',{specification:'Updated',readyForPlan:false,rationale:'Conditions remain'},p,'task-test').readyForPlan,false);
});

test('pinned Spec Kit installs review commands and runs both native SDD graphs without replaying specify',{timeout:180000},async t=>{
  const specify=process.env.WORKFLOW_SPECIFY??fileURLToPath(new URL('../qrspi-spec-kit/.venv/bin/specify',import.meta.url));
  try{await access(specify);}catch{return t.skip('Pinned Spec Kit installation required');}
  const root=await mkdtemp(join(homedir(),'sdd-review-test-')),old={...process.env},calls:string[]=[];
  let ready=true;
  const server=createServer(async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;
    const body=JSON.parse(raw),messages=JSON.stringify(body.messages);
    const stage=messages.includes('graph-assigned specify')?'specify':messages.includes('graph-assigned reconcile')?'reconcile':'plan';calls.push(stage);
    if(stage==='plan')assert(messages.includes('AUTHORITATIVE_RECONCILED_MARKER'));
    const value=stage==='specify'?{specification:'Synthetic specification',form:{}}:stage==='reconcile'?{specification:'AUTHORITATIVE_RECONCILED_MARKER',readyForPlan:ready,rationale:'Synthetic feedback'}:{plan:'Proposed plan'};
    const content=`<final-response>${JSON.stringify(value)}</final-response>`;
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.write('data: '+JSON.stringify({id:'sdd',object:'chat.completion.chunk',choices:[{index:0,delta:{role:'assistant',content},finish_reason:null}]})+'\n\n');
    res.end('data: '+JSON.stringify({id:'sdd',object:'chat.completion.chunk',choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}})+'\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));
  try{
    Object.assign(process.env,{INFERENCE_BASE_URL:`http://127.0.0.1:${(server.address() as any).port}/v1`,INFERENCE_API_KEY:'synthetic',WORKFLOW_MODEL:'fixture-model'});
    delete process.env.CF_ACCESS_CLIENT_ID;delete process.env.CF_ACCESS_CLIENT_SECRET;
    await command([specify,'init',root,'--force','--integration','generic','--integration-options=--commands-dir .agent/commands/','--ignore-agent-tools','--non-interactive'],{directory:join(root,'setup'),seconds:60});
    await command([specify,'extension','add','--dev',fileURLToPath(new URL('../../extensions/reviews',import.meta.url))],{directory:join(root,'setup'),cwd:root,seconds:60});
    for(const name of ['request','inspect','reconcile'])assert((await readFile(join(root,'.agent/commands',`speckit.reviews.${name}.md`),'utf8')).includes('Input:'));
    await configurePi(root,{setEnvironment:false});
    const step=join(root,'fixture-step.mjs');
    await writeFile(step,`import {readFileSync,writeFileSync} from 'node:fs';import {join} from 'node:path';const s=process.argv[2],h=process.env.SDD_HOME;const r=JSON.parse(readFileSync(join(h,'results',s+'.json'))).value;if(s==='reconcile')writeFileSync(join(h,'reconciliation.json'),JSON.stringify(r));console.log(JSON.stringify(s==='reconcile'?{readyForPlan:r.readyForPlan}:{saved:true}));`);
    const adapter=fileURLToPath(new URL('../agent-workflows/sdd/pi-step.ts',import.meta.url));await chmod(adapter,0o700);
    for(const branch of ['start','continue','blocked']) {
      const home=join(root,branch);await mkdir(home);await configurePi(home,{setEnvironment:false});
      ready=branch!=='blocked';
      const env={...process.env,HOME:home,PI_CODING_AGENT_DIR:join(home,'pi'),SDD_HOME:home,SDD_STEP:step,SDD_TIMEOUT_SECONDS:'45',SPECKIT_INTEGRATION_PI_EXECUTABLE:adapter};
      await mkdir(join(home,'.specify'));
      const file=fileURLToPath(new URL(`../agent-workflows/sdd-${branch==='start'?'start':'continue'}.yml`,import.meta.url));
      const result=await command([specify,'workflow','run',file,'--json','--input','context=synthetic','--input','instructions=Return JSON'],{directory:join(home,'engine'),cwd:home,env,seconds:60});
      assert.equal(JSON.parse(result.stdout).status,'completed');
      const reconciled=branch==='start'?null:JSON.parse(await readFile(join(home,'reconciliation.json'),'utf8'));if(reconciled)assert.equal(reconciled.readyForPlan,ready);
    }
    assert.deepEqual(calls,['specify','reconcile','plan','reconcile']);
  }finally{Object.keys(process.env).forEach(k=>{if(!(k in old))delete process.env[k];});Object.assign(process.env,old);await new Promise<void>(ok=>server.close(()=>ok()));await rm(root,{recursive:true,force:true});}
});
