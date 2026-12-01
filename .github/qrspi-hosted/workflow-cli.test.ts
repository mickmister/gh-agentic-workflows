import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, copyFile, readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { validateRequest, digest } from './workflow-contract.ts';
import { Runs, type Provider } from './workflow-run.ts';
import { prepare, executePrepared } from './workflow-entry.ts';
const exec=promisify(execFile);
const request=() => ({schemaVersion:1,requestId:'caller-one',mode:'workflow',workflow:{repository:'owner/repo',commit:'a'.repeat(40),path:'one.yml'},inputs:{message:'portable'},workspace:{handle:'test',ref:'bound-1'},sources:[],policy:{capabilities:['execute-tests'],timeoutSeconds:30}});
async function temporary(action: (dir:string)=>Promise<void>) { const dir=await mkdtemp(join(homedir(),'workflow-test-')); try { await action(dir); } finally { await rm(dir,{recursive:true,force:true}); } }
test('strict malformed/unknown input, pins, capability and recipe rejection',()=>{
  assert.equal(validateRequest(request()).mode,'workflow');
  for(const patch of [{extra:true},{mode:'task'},{schemaVersion:2},{workflow:{...request().workflow,commit:'main'}},{inputs:[]},{policy:{capabilities:['source-write'],timeoutSeconds:30}},{nixRecipeId:'unknown'},{workspace:{...request().workspace,extra:true}}]) assert.throws(()=>validateRequest({...request(),...patch}));
  assert.equal(digest({a:1,b:2}),digest({b:2,a:1}));
});
test('durable intent, identical/conflicting retries, uncertain dispatch never replays, timeout and cancellations',async()=>temporary(async root=>{
  const runs=new Runs(root); let effects=0, state:any='running', canceled=false;
  const provider:Provider={runtime:'fake',async launch(r) { effects++; assert.equal((await runs.read(r.runId)).state,'dispatching'); return {id:'native-1'}; },async status(r) { return {state,provider:{...r.provider!,status:state,conclusion:state==='completed'?'success':undefined}}; },async cancel() { canceled=true; }};
  const first=await runs.launch(request(),provider);
  assert.equal((await runs.launch(request(),provider)).runId,first.runId); assert.equal(effects,1);
  await assert.rejects(runs.launch({...request(),inputs:{message:'changed'}},provider),/conflict/);
  await assert.rejects(runs.launch(request(),{...provider,runtime:'different'}),/conflict/);
  assert.equal((await runs.wait(first.runId,provider,0)).outcome,'timeout');
  assert.equal((await runs.refresh(first.runId,provider,true)).state,'running'); assert(canceled);
  assert.equal((await runs.read(first.runId)).cancellationRequested,true);
  state='canceled'; assert.equal((await runs.refresh(first.runId,provider)).state,'canceled');
  canceled=false; await runs.refresh(first.runId,provider,true); assert.equal(canceled,false);
  const uncertainProvider={...provider,async launch() {effects++; throw new Error('provider timeout AFTER possible effect');}};
  const other={...request(),requestId:'uncertain'};
  const uncertain=await runs.launch(other,uncertainProvider); assert.equal(uncertain.state,'uncertain');
  await runs.launch(other,uncertainProvider); assert.equal(effects,2);
  state='completed'; assert.equal((await runs.wait(uncertain.runId,provider,1)).outcome,'completed'); assert.equal(effects,2);
}));
test('two graph-authored definitions run the actual pinned engine with no host ID changes; CLI retains native checks', {timeout:120000},async()=>temporary(async root=>{
  const checkout=join(root,'source'); await mkdir(checkout);
  await mkdir(join(checkout,'fixtures/portable'),{recursive:true});
  for(const name of ['one.yml','two.yml','check.test.mjs']) await copyFile(new URL(`fixtures/portable/${name}`,import.meta.url),join(checkout,'fixtures/portable',name));
  const git=async(args:string[]) => (await exec('git',args,{cwd:checkout})).stdout.trim();
  await git(['init','-q']); await git(['add','.']); await git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture']);
  const commit=await git(['rev-parse','HEAD']);
  const binding={repository:'owner/repo',checkout,workspace:request().workspace,capabilities:['execute-tests']};
  const config=join(root,'config.json'); await writeFile(config,JSON.stringify(binding));
  for(const [index,name] of ['one.yml','two.yml'].entries()) {
    const r=validateRequest({...request(),requestId:name,workflow:{repository:'owner/repo',commit,path:`fixtures/portable/${name}`}});
    const prepared=await prepare(r,binding);
    // Verify a dirty working tree cannot change exact Git resources.
    await writeFile(join(checkout,'fixtures/portable',name),'invalid dirty replacement');
    const input=join(root,`${index}.json`); await writeFile(input,JSON.stringify(r));
    const cli=new URL('workflow.ts',import.meta.url).pathname;
    const valid=await exec(process.execPath,['--experimental-strip-types',cli,'validate','--request',input,'--config',config,'--json']);
    assert.equal(JSON.parse(valid.stdout).valid,true);
    const launched=await exec(process.execPath,['--experimental-strip-types',cli,'run','--request',input,'--config',config,'--state-dir',join(root,'state'),'--runtime','local','--wait','--json']);
    const record=JSON.parse(launched.stdout); assert.equal(record.state,'completed'); assert.equal(record.evidence.checks.length,index+1);
    assert.equal(record.methodologyAcceptance,null);
    const state=JSON.parse((await exec(process.execPath,['--experimental-strip-types',cli,'inspect',record.runId,'--state-dir',join(root,'state'),'--json'])).stdout);
    assert.equal(state.state,'completed');
    const engineOutput=JSON.parse(await readFile(join(record.evidence.evidence.directory,'engine-output.json'),'utf8'));
    assert.equal(engineOutput.exceeded,false); assert.equal(engineOutput.code,0);
    const historyDir=join(record.evidence.evidence.directory,'.specify/workflows/runs');
    const nativeRuns=await readdir(historyDir); assert.equal(nativeRuns.length,1);
    const histories=await readdir(join(historyDir,nativeRuns[0]));
    const records=await Promise.all(histories.filter(f=>f.endsWith('.json')).map(async f=>JSON.parse(await readFile(join(historyDir,nativeRuns[0],f),'utf8'))));
    assert(records.some(h=>h.status==='completed' && Object.keys(h.step_results??{}).length===index+1));
    assert.equal(prepared.graph.steps.length,index+1);
    const repeated=JSON.parse((await exec(process.execPath,['--experimental-strip-types',cli,'run','--request',input,'--config',config,'--state-dir',join(root,'state'),'--runtime','local','--wait','--json'])).stdout);
    assert.equal(repeated.runId,record.runId);
  }
  await assert.rejects(prepare(validateRequest({...request(),workflow:{...request().workflow,commit,path:'fixtures/portable/one.yml'},sources:[{repository:'owner/other',commit,member:'other'}]}),binding),/source members/);
  await assert.rejects(prepare(validateRequest({...request(),workflow:{...request().workflow,commit,path:'fixtures/portable/one.yml'}}),{...binding,capabilities:[]}),/authorized/);
}));
test('actual command rejection and owned timeout are not completion or approval', {timeout:120000},async()=>temporary(async root=>{
  const base = {request:validateRequest(request()),files:[{path:'fixtures/fail.test.mjs',content:"import {test} from 'node:test'; import assert from 'node:assert/strict'; test('red',()=>assert.fail('intentional regression'));"}],definitionDigest:'fixture',engine:(await import('./workflow-contract.ts')).engine,
    graph:{schema_version:'1.0',workflow:{id:'red-check',name:'Red check',version:'0.1.0'},steps:[{id:'check',type:'capability',adapter:'node-test',file:'fixtures/fail.test.mjs'}]}};
  const failed = await executePrepared(base,join(root,'failed'));
  assert.equal(failed.state,'failed'); assert.equal(failed.methodologyAcceptance,null); assert(failed.durationMs > 0);
  const quiet={...base,request:{...base.request,policy:{...base.request.policy,timeoutSeconds:1}},files:[{path:'fixtures/fail.test.mjs',content:"setInterval(()=>{},1000);"}]};
  const timedOut=await executePrepared(quiet,join(root,'timeout'));
  assert.equal(timedOut.state,'failed'); assert.equal(timedOut.cleanup.engineClosed,true);
  const canceled=new AbortController(); canceled.abort();
  const stopped=await executePrepared(base,join(root,'stopped'),canceled.signal);
  assert.equal(stopped.state,'canceled'); assert.equal(stopped.cleanup.engineClosed,true); assert.equal(stopped.cleanup.descendantSettlementVerified,false);
}));
test('CLI emits one versioned JSON error with a nonzero exit, no config required for unsupported modes',async()=>{
  const cli=new URL('workflow.ts',import.meta.url).pathname;
  for(const args of [['task'],['cancel','bad-id'],['run','--runtime','github-actions','--request','missing','--config','missing'],['validate','--bogus']]) {
    await assert.rejects(exec(process.execPath,['--experimental-strip-types',cli,...args,'--json']), (e:any) => {
      assert.equal(e.code,1); const v=JSON.parse(e.stdout); assert.equal(v.schemaVersion,1); assert.equal(v.error.code,'INVALID_OR_UNSUPPORTED'); return true;
    });
  }
});
