import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,chmod,rm,access} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:http';
import {command} from '../../runner/src/process.ts';
import {protocol,Documents} from './documents.ts';
import {configurePi} from './pi.ts';
import {inspectFeedback,stageResult,type Checkpoint} from '../agent-workflows/sdd/checkpoint.ts';
import {run} from '../agent-workflows/sdd/host.ts';
import {claimPrivateRecord} from './private-claim.ts';
import {PrivateStore} from './storage.ts';
import {recoverSpecification} from '../agent-workflows/sdd/recovery.ts';
import {runStage} from '../agent-workflows/sdd/step.ts';
import {Ajv} from 'ajv';
import {parse} from 'yaml';
import {digest} from './workflow-contract.ts';
assert.equal(typeof run,'function'); // Include workflow-owned bindings in typechecking.

test('unsupported colon-bearing Bead resources fail the declared schema before inference',async()=>{
  const graph=parse(await readFile(new URL('../agent-workflows/sdd-start.yml',import.meta.url),'utf8'));
  const valid=new Ajv({strict:true}).compile(graph['x-host'].inputSchema);
  assert(!valid({operation:'start',topic:'Trial',bead:'task:trial'}));
  assert(valid({operation:'start',topic:'Trial',bead:'task-16a.14'}));
});

test('real stage handler retains validated output before publication failure and preserves unresolved feedback',async t=>{
  if(!process.env.GITHUB_ULTIMATE_ROOT)return t.skip('Explicit production protocol checkout required');
  const p=await protocol(process.env.GITHUB_ULTIMATE_ROOT),root=await mkdtemp(join(homedir(),'sdd-stage-test-'));
  const events:string[]=[],retained=new Map<string,any>();
  const form={format:'standard',id:'sdd_clarification',task_id:'task-test',title:'Scope',goal:'Set bounds',questions:[
    {type:'choices',id:'scope',title:'Scope?',choices:[{id:'small',label:'Small',description:'One repo',prosAndCons:{pros:['Bounded'],cons:['Partial']}}]}]};
  const assignment={key:'sdd/test',id:'a'.repeat(64),bead:'task-test',topic:'Trial',request:{workspace:{handle:'test',ref:'stable'},workflow:{commit:'b'.repeat(40)},inputs:{}},
    feedback:{responsePin:{resource:'review-requests/old/responses/human.json',version_kind:'git-blob',version:'c'.repeat(40),snapshot:'d'.repeat(40)}},checkpoint:{link:'https://example.invalid/review'}};
  const store={put:async(key:string,value:any)=>{events.push('retain');retained.set(key,value);return {} as any;}};
  const docs={ready:()=>({}),save:async(resource:string,text:string)=>{events.push('save');assert(text.includes('Human feedback provenance'));return {resource,version_kind:'git-blob' as const,version:'e'.repeat(40),snapshot:'f'.repeat(40)};}};
  try{
    await mkdir(join(root,'results'));await writeFile(join(root,'assignment.json'),JSON.stringify(assignment));
    await writeFile(join(root,'results/specify.json'),JSON.stringify({native:{nativeVerified:true},value:{specification:'Trial specification',form}}));
    await assert.rejects(runStage('specify',{home:root,store,docs,protocol:p,seed:{},publish:async()=>{events.push('publish');throw Error('Lost publication');}}),/Lost publication/);
    assert.deepEqual(events,['retain','publish']);assert.equal(retained.get('sdd/test/stages/specify.json').value.specification,'Trial specification');
    await writeFile(join(root,'results/reconcile.json'),JSON.stringify({native:{nativeVerified:true},value:{specification:'Keep requested conditions',readyForPlan:false,rationale:'More discussion required'}}));
    await runStage('reconcile',{home:root,store,docs,protocol:p,seed:{}});
    const result=JSON.parse(await readFile(join(root,'result.json'),'utf8'));assert.equal(result.status,'needs-discussion');assert.equal(result.phaseApproval,false);
    const reconciliation=JSON.parse(await readFile(join(root,'reconciliation.json'),'utf8'));assert.deepEqual(reconciliation.response,assignment.feedback.responsePin);
    await writeFile(join(root,'results/plan.json'),JSON.stringify({native:{nativeVerified:true},value:{plan:'Must not publish'}}));
    await assert.rejects(runStage('plan',{home:root,store,docs,protocol:p,seed:{},publish:async()=>{throw Error('Unexpected publication');}}),/Unresolved feedback/);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('recovery extracts one settled retained answer above the legacy 8KB limit without inference',()=>{
  const request={requestId:'failed-start',workflow:{commit:'a'.repeat(40)},workspace:{handle:'test',ref:'stable'},inputs:{operation:'start'}};
  const value={specification:'x'.repeat(10000),form:{}},content=`<final-response>${JSON.stringify(value)}</final-response>`;
  const files={
    '/private/session/session.jsonl':[JSON.stringify({type:'session',id:'native-one'}),JSON.stringify({type:'message',message:{role:'assistant',stopReason:'stop',content:[{type:'text',text:content}]}})].join('\n'),
    '/private/session/identity.json':JSON.stringify({role:'specify'}),
    '/private/session/output.json':JSON.stringify({code:0,truncated:false})};
  const expected={requestId:request.requestId,engine:request.workflow.commit,workspace:'test',workspaceRef:'stable'};
  assert.deepEqual(recoverSpecification({request},{files},expected).result.value,value);
  assert.throws(()=>recoverSpecification({request},{files},{...expected,engine:'b'.repeat(40)}),/binding/);
  files['/private/session/output.json']=JSON.stringify({code:0,truncated:true});
  assert.throws(()=>recoverSpecification({request},{files},expected),/settle/);
});

test('competing human continuations use provider conditional create, not preflight writes',async()=>{
  let claimed=false,requests=0,etag='"claim"';
  const server=createServer(async(req,res)=>{
    requests++;assert.equal(req.method,'PUT');
    const conflict=req.headers['if-match']?req.headers['if-match']!==etag:claimed;
    if(!req.headers['if-match'])assert.equal(req.headers['if-none-match'],'*');
    if(!conflict){if(claimed)etag='"successor"';claimed=true;}for await(const _ of req){}
    if(conflict)res.writeHead(412,{'content-type':'application/xml'}).end('<Error><Code>PreconditionFailed</Code></Error>');
    else res.writeHead(200,{etag}).end();
  });
  await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));
  const store=new PrivateStore({S3_CACHE_URL:`http://127.0.0.1:${(server.address() as any).port}`,S3_CACHE_BUCKET:'test',S3_CACHE_ACCESS_KEY_ID:'test',S3_CACHE_SECRET_ACCESS_KEY:'test',S3_CACHE_PATH_STYLE:'true'});
  try{
    const results=await Promise.allSettled([1,2].map(id=>claimPrivateRecord(store,'sdd/test/continuation-claim.json',{id},AbortSignal.timeout(5000))));
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(requests,2);
    await assert.rejects(claimPrivateRecord(store,'sdd/test/continuation-claim.json',{id:3},AbortSignal.timeout(5000),'"stale"'));
    await claimPrivateRecord(store,'sdd/test/continuation-claim.json',{id:3},AbortSignal.timeout(5000),'"claim"');
    await assert.rejects(claimPrivateRecord(store,'sdd/test/continuation-claim.json',{id:4},AbortSignal.timeout(5000),'"claim"'));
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
  const equivalent:any=structuredClone(formValue);delete equivalent.format;equivalent.questions[0].type='multi-select';
  equivalent.additional_notes=equivalent.questions.pop();delete equivalent.additional_notes.id;
  assert.deepEqual(stageResult('specify',{specification:'Spec',form:equivalent},p,'task-test').form,p.parseRecord(JSON.stringify(formValue)));
});

test('pinned Spec Kit installs review commands and runs both native SDD graphs without replaying specify',{timeout:180000},async t=>{
  const specify=process.env.WORKFLOW_SPECIFY??fileURLToPath(new URL('../qrspi-spec-kit/.venv/bin/specify',import.meta.url));
  try{await access(specify);}catch{return t.skip('Pinned Spec Kit installation required');}
  const root=await mkdtemp(join(homedir(),'sdd-review-test-')),old={...process.env},calls:string[]=[];
  let ready=true;
  const server=createServer(async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;
    const body=JSON.parse(raw),messages=JSON.stringify(body.messages);
    assert(messages.includes('LARGE_FEEDBACK_MARKER') && messages.length>180000);
    const stage=messages.includes('graph-assigned specify')?'specify':messages.includes('graph-assigned reconcile')?'reconcile':'plan';calls.push(stage);
    if(stage==='plan')assert(messages.includes('AUTHORITATIVE_RECONCILED_MARKER'));
    const value=stage==='specify'?{specification:'Synthetic specification '+ 'x'.repeat(9000),form:{}}:stage==='reconcile'?{specification:'AUTHORITATIVE_RECONCILED_MARKER',readyForPlan:ready,rationale:'Synthetic feedback'}:{plan:'Proposed plan'};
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
      await writeFile(join(home,'prompt-inputs.json'),JSON.stringify({context:'LARGE_FEEDBACK_MARKER'+ 'x'.repeat(180000),instructions:'Return JSON',specify_instructions:'',clarify_instructions:'',plan_instructions:''}));
      await mkdir(join(home,'.specify'));
      const file=fileURLToPath(new URL(`../agent-workflows/sdd-${branch==='start'?'start':'continue'}.yml`,import.meta.url));
      const result=await command([specify,'workflow','run',file,'--json','--input','context=@sdd-context','--input','instructions=@sdd-instructions'],{directory:join(home,'engine'),cwd:home,env,seconds:60});
      assert.equal(JSON.parse(result.stdout).status,'completed');
      const reconciled=branch==='start'?null:JSON.parse(await readFile(join(home,'reconciliation.json'),'utf8'));if(reconciled)assert.equal(reconciled.readyForPlan,ready);
    }
    assert.deepEqual(calls,['specify','reconcile','plan','reconcile']);
  }finally{Object.keys(process.env).forEach(k=>{if(!(k in old))delete process.env[k];});Object.assign(process.env,old);await new Promise<void>(ok=>server.close(()=>ok()));await rm(root,{recursive:true,force:true});}
});

test('production host round trip uses published nugs, exact protocol, local S3 and synthetic native inference',{timeout:180000},async t=>{
  if(!process.env.GITHUB_ULTIMATE_ROOT)return t.skip('Explicit production protocol checkout required');
  const specify=process.env.WORKFLOW_SPECIFY??fileURLToPath(new URL('../qrspi-spec-kit/.venv/bin/specify',import.meta.url));
  try{await access(specify);}catch{return t.skip('Pinned Spec Kit installation required');}
  const root=await mkdtemp(join(homedir(),'sdd-host-integration-')),old={...process.env},objects=new Map<string,string>(),calls:string[]=[];
  const form={format:'standard',id:'sdd_clarification',task_id:'task-test',title:'Trial scope',goal:'Clarify bounds',questions:[
    {type:'choices',id:'scope',title:'Which scope?',description:'Select trial coverage.',choices:[{id:'bounded',label:'Bounded',description:'One repo',prosAndCons:{pros:['Small'],cons:['Limited']}}]},
    {type:'textarea',id:'additional_notes',title:'Additional notes'}]};
  const server=createServer(async(req,res)=>{
    let body='';for await(const part of req)body+=part;
    if(req.url?.startsWith('/bucket/')) {
      const key=req.url.split('?')[0];
      if(req.method==='PUT') {
        if(req.headers['if-none-match']==='*' && objects.has(key)){res.writeHead(412,{'content-type':'application/xml'}).end('<Error><Code>PreconditionFailed</Code></Error>');return;}
        objects.set(key,body);res.writeHead(200,{etag:'"'+digest(body)+'"'}).end();return;
      }
      const text=objects.get(key);if(text===undefined){res.writeHead(404,{'content-type':'application/xml'}).end('<Error><Code>NoSuchKey</Code></Error>');return;}
      res.writeHead(200,{'content-type':'application/json',etag:'"'+digest(text)+'"'}).end(text);return;
    }
    const messages=JSON.stringify(JSON.parse(body).messages),stage=messages.includes('graph-assigned specify')?'specify':messages.includes('graph-assigned reconcile')?'reconcile':'plan';calls.push(stage);
    if(stage==='specify')assert(messages.includes('Core specification instructions:') && messages.includes('specification'));
    if(stage!=='specify')assert(messages.includes('KEEP_ALL_NOTES_MARKER'));
    if(stage==='plan')assert(messages.includes('RECONCILED_SPEC_MARKER'));
    const value=stage==='specify'?{specification:'# Bounded trial\nExisting behavior is not policy.',form}:stage==='reconcile'?
      {specification:'# RECONCILED_SPEC_MARKER\nPreserve human conditions.',readyForPlan:true,rationale:'Requirements clear; no source authority'}:{plan:'# Proposed technical plan\nDo not implement.'};
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.write('data: '+JSON.stringify({id:'integrated',object:'chat.completion.chunk',choices:[{index:0,delta:{role:'assistant',content:`<final-response>${JSON.stringify(value)}</final-response>`},finish_reason:null}]})+'\n\n');
    res.end('data: '+JSON.stringify({id:'integrated',object:'chat.completion.chunk',choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}})+'\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));
  try{
    const url=`http://127.0.0.1:${(server.address() as any).port}`,remote=join(root,'storage.git');
    execFileSync('git',['init','--bare','--quiet',remote]);
    const bin=join(root,'bin');await mkdir(bin);
    // Test-only guard delegates to the unchanged published CLI. It reproduces
    // bootstrap Git authentication's dependence on the trusted host HOME.
    await writeFile(join(bin,'nugs'),`#!/bin/sh\n[ "$HOME" = "${root}" ] || exit 71\nexec "${resolve('node_modules/.bin/nugs')}" "$@"\n`,{mode:0o700});
    Object.assign(process.env,{HOME:root,XDG_CONFIG_HOME:join(root,'config'),XDG_CACHE_HOME:join(root,'cache'),PATH:bin+':'+resolve('node_modules/.bin')+':'+old.PATH,
      NUGS_STORAGE_URL:remote,REVIEW_REPOSITORY:'test/storage',REVIEW_APP_URL:'https://example.test/',REVIEW_WORKSPACE:'fixture',QRSPI_HOME:root,
      NUGS_WORKSPACE_SEED:JSON.stringify({schema_version:2,workspace:'fixture',workspace_ref:'ws-'+'a'.repeat(32),engagement:'test'}),
      WORKFLOW_SPECIFY:specify,INFERENCE_BASE_URL:url+'/v1',INFERENCE_API_KEY:'synthetic',WORKFLOW_MODEL:'fixture-model',DEVELOPMENT_OPERATORS:'github:123',
      S3_CACHE_URL:url,S3_CACHE_BUCKET:'bucket',S3_CACHE_PREFIX:'test',S3_CACHE_PATH_STYLE:'true',S3_CACHE_ACCESS_KEY_ID:'test',S3_CACHE_SECRET_ACCESS_KEY:'test'});
    delete process.env.CF_ACCESS_CLIENT_ID;delete process.env.CF_ACCESS_CLIENT_SECRET;
    const base={schemaVersion:1 as const,mode:'workflow' as const,workflow:{repository:'test/repo',commit:'b'.repeat(40),path:'.github/agent-workflows/sdd-start.yml'},
      workspace:{handle:'fixture',ref:'ws-'+'a'.repeat(32)},sources:[],policy:{capabilities:['pi-text'],timeoutSeconds:90}};
    const first=await run({request:{...base,requestId:'integrated-start',inputs:{operation:'start',topic:'Brownfield trial',bead:'task-test'}},definition:await readFile(new URL('../agent-workflows/sdd-start.yml',import.meta.url),'utf8')});
    assert.equal(first.status,'awaiting-human');assert.equal(first.phaseApproval,false);
    const store=new PrivateStore(),cp=(await store.read(`sdd/${first.checkpoint}/checkpoint.json`))!.value;
    const docs=new Documents(root,'fixture'),p=await protocol(old.GITHUB_ULTIMATE_ROOT!);
    const response=p.parseReviewArtifact(JSON.stringify({kind:'review-response',schema_version:1,transport:'workspace-resources',id:'human',
      request:{id:cp.requestId,version:cp.review.version,snapshot:cp.review.snapshot},reviewer:'github:123',intent:'feedback',comments:[],progress:[],forms:[
        {member_id:'clarification',bead_id:'task-test',form_id:'sdd_clarification',dsl:cp.form,intent:'discussion',answers:{scope:{bounded:true},scope_bounded_more_info:'KEEP_ALL_NOTES_MARKER',additional_notes:'No implementation'}}]}));
    const responsePin=await docs.save(`review-requests/${cp.requestId}/responses/human.json`,JSON.stringify(response));
    const final=await run({request:{...base,workflow:{...base.workflow,path:'.github/agent-workflows/sdd-continue.yml'},requestId:'integrated-continue',inputs:{operation:'continue',checkpoint:first.checkpoint,response:responsePin}},
      definition:await readFile(new URL('../agent-workflows/sdd-continue.yml',import.meta.url),'utf8')});
    assert.equal(final.status,'plan-proposed');assert.equal(final.phaseApproval,false);assert(final.reportUrl.includes('-plan?'));
    assert((await docs.pin(final.specification)).includes(responsePin.version));assert((await docs.pin(final.plan)).includes('Proposed technical plan'));
    assert.deepEqual(calls,['specify','reconcile','plan']);
    for(const phase of ['specify','reconcile','plan'])assert(await store.read(`sdd/${first.checkpoint}/stages/${phase}.json`));
    await assert.rejects(run({request:{...base,requestId:'duplicate-continue',inputs:{operation:'continue',checkpoint:first.checkpoint,response:responsePin}},definition:''}));
    assert.deepEqual(calls,['specify','reconcile','plan']);store.client.destroy();
  }finally{Object.keys(process.env).forEach(k=>{if(!(k in old))delete process.env[k];});Object.assign(process.env,old);await new Promise<void>(ok=>server.close(()=>ok()));await rm(root,{recursive:true,force:true});}
});
