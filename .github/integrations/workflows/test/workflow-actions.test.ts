import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Runs} from '../../../../packages/workflow-runtime/src/run-observations.ts';
import {actionsHost,type ActionsAPI} from '../workflow-actions.ts';
import {dispatch} from '../../../../packages/workflow-runtime/src/workflow-operation.ts';
import {mcp} from '../workflow-mcp.ts';
import {digest} from '../../../../packages/workflow-runtime/src/execution-contract.ts';

test('Actions lost acknowledgement, shared discovery, exact receipt binding and no duplicate dispatch across CLI/MCP lifecycle',async()=>{
  const root=await mkdtemp(join(tmpdir(),'actions-provider-')),commit='a'.repeat(40);let posts=0,visible=false,cancels=0,observationVisible=false;
  const request={schemaVersion:1,requestId:'actions-review',mode:'workflow',workflow:{repository:'owner/repo',commit,path:'agent-workflows/review.yml'},workspace:{handle:'fixture',ref:'ws-'+'b'.repeat(32)},sources:[],inputs:{assignment:{process:'review',thread:'review',member:'repo',task:'Review',acceptanceCriteria:['Works']},source:{repository:'owner/source',commit:'c'.repeat(40),member:'repo'},baseCommit:'d'.repeat(40)},policy:{capabilities:['pi-native','execute-tests'],timeoutSeconds:21600}};
  let record:any;

  const api:ActionsAPI=async(path,_method='GET',_body)=>{
    if(path.endsWith('/dispatches')){posts++;assert.equal(JSON.parse((await readFile(join(root,digest({requestId:request.requestId}),'record.json'),'utf8'))).state,'dispatching');

      throw Error('Lost acknowledgement after dispatch');}

    if(path.endsWith('/cancel')){cancels++;

      return;}

    if(path.includes('/commits/') && !path.includes('check-runs'))return {sha:commit};

    if(path.includes('/contents/')){
      const text=path.includes('catalog.json')?'[{"path":"agent-workflows/review.yml"}]':await readFile(new URL('../../../../agent-workflows/review.yml',import.meta.url),'utf8');

      return {type:'file',encoding:'base64',size:Buffer.byteLength(text),content:Buffer.from(text).toString('base64')};
    }

    if(path.includes('/runs?'))return {workflow_runs:visible?[{id:42,run_attempt:1,display_title:'Workflow actions-review · run',head_sha:commit,head_branch:'main',event:'workflow_dispatch',created_at:record.createdAt,status:'completed',conclusion:'success'}]:[]};

    if(path.endsWith('/actions/runs/42'))return {id:42,run_attempt:1,display_title:'Workflow actions-review · run',head_sha:commit,head_branch:'main',event:'workflow_dispatch',created_at:record.createdAt,status:'completed',conclusion:'success'};

    if(path.includes('/check-runs'))return {check_runs:!observationVisible?[]:path.endsWith('page=1')?Array.from({length:100},()=>({name:'Unrelated'})):[{name:'Workflow observation',status:'completed',app:{slug:'github-actions'},external_id:`workflow:${record.runId}:42`,output:{summary:JSON.stringify({runId:record.runId,requestDigest:digest(request),executionId:'42-1',status:'completed',result:{acceptance:'exhausted',reportUrl:'https://example.test/review'}})}}]};

    throw Error('Unexpected API route '+path);
  };

  const host=actionsHost(new Runs(root),{repository:'owner/repo',ref:'main',workspace:request.workspace,context:{},allowSourceEffects:false},api);
  const op=(operation:string,rest={})=>({schemaVersion:1,operationId:'call',operation,...rest});

  try {
    const listed:any=await dispatch(op('list'),host);

    assert.equal(listed.value.workflows[0].id,'review-test');
    const launched:any=await dispatch(op('run',{runtime:'github-actions',request}),host);

    record=launched.value;assert.equal(record.state,'uncertain');assert.equal(posts,1);
    const throughMcp:any=await mcp({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'workflow_operation',arguments:op('run',{runtime:'github-actions',request})}},host);

    assert.equal(JSON.parse(throughMcp.result.content[0].text).value.runId,record.runId);assert.equal(posts,1);
    const timeout:any=await dispatch(op('wait',{runId:record.runId,timeoutSeconds:0}),host);

    assert.equal(timeout.value.outcome,'timeout');assert.equal(cancels,0);
    visible=true;const pending:any=await dispatch(op('status',{runId:record.runId}),host);

    assert.equal(pending.value.state,'uncertain');assert.equal(pending.value.evidence.observation,'pending');
    observationVisible=true;const settled:any=await dispatch(op('status',{runId:record.runId}),host);

    assert.equal(settled.value.state,'completed');assert.equal(settled.value.evidence.result.acceptance,'exhausted','transport success is not review acceptance');
    const evidence:any=await dispatch(op('evidence',{runId:record.runId}),host);

    assert.equal(evidence.value.evidence.executionId,'42-1');assert.equal(posts,1);
  } finally {await rm(root,{recursive:true,force:true});}
});
