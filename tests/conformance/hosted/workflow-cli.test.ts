import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, copyFile, readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { validateRequest, digest } from '../../../packages/workflow-runtime/src/execution-contract.ts';
import { Runs, type Provider } from '../../../packages/workflow-runtime/src/run-observations.ts';
import { prepare, executePrepared } from '../../../packages/workflow-runtime/src/spec-kit-executor.ts';

const exec=promisify(execFile);
const request=() => ({schemaVersion:1,requestId:'caller-one',mode:'workflow',workflow:{repository:'owner/repo',commit:'a'.repeat(40),path:'one.yml'},inputs:{message:'portable'},workspace:{handle:'test',ref:'bound-1'},sources:[],policy:{capabilities:['execute-tests'],timeoutSeconds:30}});

async function temporary(action: (dir:string)=>Promise<void>) { const dir=await mkdtemp(join(homedir(),'workflow-test-'));

  try { await action(dir); } finally { await rm(dir,{recursive:true,force:true}); } }

test('strict malformed/unknown input, pins, capability and recipe rejection',()=>{
  assert.equal(validateRequest(request()).mode,'workflow');
  for(const patch of [{extra:true},{mode:'task'},{schemaVersion:2},{workflow:{...request().workflow,commit:'main'}},{inputs:[]},{policy:{capabilities:['source-write'],timeoutSeconds:30}},{nixRecipeId:'unknown'},{workspace:{...request().workspace,extra:true}}]) assert.throws(()=>validateRequest({...request(),...patch}));

  for (const field of ['repository','commit']) for (const value of [[request().workflow[field as 'repository'|'commit']],42,null,{}]) {
    assert.throws(()=>validateRequest({...request(),workflow:{...request().workflow,[field]:value}}));
  }

  for (const field of ['repository','commit','member']) for (const value of [['valid'],42,null,{}]) {
    assert.throws(()=>validateRequest({...request(),sources:[{repository:'owner/repo',commit:'a'.repeat(40),member:'app',[field]:value}]}));
  }

  assert.equal(digest({a:1,b:2}),digest({b:2,a:1}));
});
test('durable intent, identical/conflicting retries, uncertain dispatch never replays, timeout and cancellations',async()=>temporary(async root=>{
  const runs=new Runs(root); let effects=0, state:any='running', canceled=false;
  const provider:Provider={runtime:'fake',async launch(r) { effects++; assert.equal((await runs.read(r.runId)).state,'dispatching');

      return {id:'native-1'}; },async status(r) { return {state,provider:{...r.provider!,status:state,conclusion:state==='completed'?'success':undefined}}; },async cancel() { canceled=true; }};
  const first=await runs.launch(request(),provider);

  assert.equal((await runs.launch(request(),provider)).runId,first.runId); assert.equal(effects,1);
  await assert.rejects(runs.launch({...request(),inputs:{message:'changed'}},provider),/conflict/);
  await assert.rejects(runs.launch(request(),{...provider,runtime:'different'}),/conflict/);
  assert.equal((await runs.wait(first.runId,provider,0)).outcome,'timeout');
  assert.equal((await runs.refresh(first.runId,provider,true)).state,'running'); assert(canceled);
  assert.equal((await runs.read(first.runId)).cancellationRequested,true);
  state='canceled'; assert.equal((await runs.refresh(first.runId,provider)).state,'canceled');
  canceled=false; await runs.refresh(first.runId,provider,true); assert.equal(canceled,false);
  const uncertainProvider={...provider,async launch() {effects++;

      throw new Error('provider timeout AFTER possible effect');}};
  const other={...request(),requestId:'uncertain'};
  const uncertain=await runs.launch(other,uncertainProvider);

  assert.equal(uncertain.state,'uncertain');
  await runs.launch(other,uncertainProvider); assert.equal(effects,2);
  state='completed'; assert.equal((await runs.wait(uncertain.runId,provider,1)).outcome,'completed'); assert.equal(effects,2);
}));
test('two graph-authored definitions run the actual pinned engine with no host ID changes; CLI retains native checks', {timeout:120000},async()=>temporary(async root=>{
  const checkout=join(root,'source');

  await mkdir(checkout);
  await mkdir(join(checkout,'fixtures/portable'),{recursive:true});
  for(const name of ['one.yml','two.yml','check.test.mjs']) await copyFile(new URL(`../fixtures/portable/${name}`,import.meta.url),join(checkout,'fixtures/portable',name));
  const git=async(args:string[]) => (await exec('git',args,{cwd:checkout})).stdout.trim();

  await git(['init','-q']); await git(['add','.']); await git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture']);
  const commit=await git(['rev-parse','HEAD']);
  const binding={repository:'owner/repo',checkout,workspace:request().workspace,capabilities:['execute-tests']};
  const config=join(root,'config.json');

  await writeFile(config,JSON.stringify(binding));

  for(const [index,name] of ['one.yml','two.yml'].entries()) {
    const r=validateRequest({...request(),requestId:name,workflow:{repository:'owner/repo',commit,path:`fixtures/portable/${name}`}});
    const prepared=await prepare(r,binding);

    // Verify a dirty working tree cannot change exact Git resources.
    await writeFile(join(checkout,'fixtures/portable',name),'invalid dirty replacement');
    const input=join(root,`${index}.json`);

    await writeFile(input,JSON.stringify(r));
    const cli=new URL('../../../packages/workflow-runtime/src/workflow-cli.ts',import.meta.url).pathname;
    const valid=await exec(process.execPath,['--experimental-strip-types',cli,'validate','--request',input,'--config',config,'--json']);

    assert.equal(JSON.parse(valid.stdout).valid,true);
    const launched=await exec(process.execPath,['--experimental-strip-types',cli,'run','--request',input,'--config',config,'--state-dir',join(root,'state'),'--runtime','local','--wait','--json']);
    const record=JSON.parse(launched.stdout);

    assert.equal(record.state,'completed'); assert.equal(record.evidence.checks.length,index+1);
    assert.equal(record.methodologyAcceptance,null);
    const state=JSON.parse((await exec(process.execPath,['--experimental-strip-types',cli,'inspect',record.runId,'--state-dir',join(root,'state'),'--json'])).stdout);

    assert.equal(state.state,'completed');
    const engineOutput=JSON.parse(await readFile(join(record.evidence.evidence.directory,'engine-output.json'),'utf8'));

    assert.equal(engineOutput.exceeded,false); assert.equal(engineOutput.code,0);
    const historyDir=join(record.evidence.evidence.directory,'.specify/workflows/runs');
    const nativeRuns=await readdir(historyDir);

    assert.equal(nativeRuns.length,1);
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
  const base = {request:validateRequest(request()),files:[{path:'fixtures/fail.test.mjs',content:"import {test} from 'node:test'; import assert from 'node:assert/strict'; test('red',()=>assert.fail('intentional regression'));"}],definitionDigest:'fixture',engine:(await import('../../../packages/workflow-runtime/src/execution-contract.ts')).engine,
    graph:{schema_version:'1.0',workflow:{id:'red-check',name:'Red check',version:'0.1.0'},steps:[{id:'check',type:'capability',adapter:'node-test',file:'fixtures/fail.test.mjs'}]}};
  const failed = await executePrepared(base,join(root,'failed'));

  assert.equal(failed.state,'failed'); assert.equal(failed.methodologyAcceptance,null); assert(failed.durationMs > 0);
  const quiet={...base,request:{...base.request,policy:{...base.request.policy,timeoutSeconds:1}},files:[{path:'fixtures/fail.test.mjs',content:"setInterval(()=>{},1000);"}]};
  const timedOut=await executePrepared(quiet,join(root,'timeout'));

  assert.equal(timedOut.state,'failed'); assert.equal(timedOut.cleanup.engineClosed,true);
  const canceled=new AbortController();

  canceled.abort();
  const stopped=await executePrepared(base,join(root,'stopped'),canceled.signal);

  assert.equal(stopped.state,'canceled'); assert.equal(stopped.cleanup.engineClosed,true); assert.equal(stopped.cleanup.descendantSettlementVerified,false);
}));
test('CLI emits one versioned JSON error with a nonzero exit, no config required for unsupported modes',async()=>{
  const cli=new URL('../../../packages/workflow-runtime/src/workflow-cli.ts',import.meta.url).pathname;

  for(const args of [['task'],['cancel','bad-id'],['run','--runtime','github-actions','--request','missing','--config','missing'],['validate','--bogus']]) {
    await assert.rejects(exec(process.execPath,['--experimental-strip-types',cli,...args,'--json']), (e:any) => {
      assert.equal(e.code,1); const v=JSON.parse(e.stdout);

      assert.equal(v.schemaVersion,1); assert.equal(v.error.code,'INVALID_OR_UNSUPPORTED');

      return true;
    });
  }
});

test('invalid IDs reject before creating any state directory or lock path',async()=>temporary(async root=>{
  const state=join(root,'not-created'), runs=new Runs(state);
  const provider:Provider={runtime:'fake',async launch(){throw Error('unexpected');},async status(){throw Error('unexpected');},async cancel(){throw Error('unexpected');}};

  for(const id of ['../escape','../../escape','', 'g'.repeat(64)]) {
    await assert.rejects(runs.locked(id,async()=>{}),/Invalid run ID/);
    await assert.rejects(runs.refresh(id,provider),/Invalid run ID/);
    await assert.rejects(runs.wait(id,provider,1),/Invalid run ID/);
  }

  assert.deepEqual(await readdir(root),[]);
}));
test('wait deadline bounds delayed or stalled provider observations without replay or cancellation',async()=>temporary(async root=>{
  for(const never of [false,true]) {
    const runs=new Runs(join(root,String(never))); let effects=0, cancels=0, observations=0;
    let settle!: (v:any)=>void;
    const pending=new Promise<any>(ok=>settle=ok);
    const provider:Provider={runtime:'fake',async launch(){effects++;

        return {id:'native'};},async status(){observations++;

        return pending;},async cancel(){cancels++;}};
    const r=await runs.launch(request(),provider);
    const started=Date.now();
    const result=await runs.wait(r.runId,provider,0.05);

    assert.equal(result.outcome,'timeout'); assert(Date.now()-started < 1000);
    assert.equal(effects,1); assert.equal(cancels,0); assert.equal(observations,1);
    assert.equal((await runs.read(r.runId)).state,'queued');
    assert(!(await readdir(runs.root)).some(f=>f.endsWith('.lock')));

    if(!never) {
      settle({state:'completed',provider:{id:'native'}});
      await new Promise(ok=>setTimeout(ok,10));
      assert.equal((await runs.read(r.runId)).state,'queued'); // late response discarded
      assert.equal((await runs.wait(r.runId,provider,1)).outcome,'completed');
    }
  }
}));
test('foreground CLI interruption settles owned quiet checks and persists evidence without replay', {timeout:30000},async()=>temporary(async root=>{
  const checkout=join(root,'source');

  await mkdir(join(checkout,'fixtures'),{recursive:true});
  await writeFile(join(checkout,'fixtures/quiet.test.mjs'),
    "import {writeFileSync} from 'node:fs'; writeFileSync('quiet.pid',String(process.pid)); setInterval(()=>{},1000);");
  await writeFile(join(checkout,'fixtures/quiet.yml'),
    "schema_version: '1.0'\nworkflow: {id: quiet, name: Quiet, version: 0.1.0}\nx-portable: {inputs: [message], files: [fixtures/quiet.test.mjs]}\nsteps:\n  - {id: quiet, type: capability, adapter: node-test, file: fixtures/quiet.test.mjs}\n");
  const git=async(args:string[]) => (await exec('git',args,{cwd:checkout})).stdout.trim();

  await git(['init','-q']); await git(['add','.']); await git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','quiet fixture']);
  const commit=await git(['rev-parse','HEAD']);
  const config=join(root,'config.json'), input=join(root,'request.json'), state=join(root,'state');

  await writeFile(config,JSON.stringify({repository:'owner/repo',checkout,workspace:request().workspace,capabilities:['execute-tests']}));
  const cli=new URL('../../../packages/workflow-runtime/src/workflow-cli.ts',import.meta.url).pathname;

  for(const signal of ['SIGTERM','SIGINT'] as const) {
    const r={...request(),requestId:signal,workflow:{repository:'owner/repo',commit,path:'fixtures/quiet.yml'}};

    await writeFile(input,JSON.stringify(r));
    const args=['--experimental-strip-types',cli,'run','--request',input,'--config',config,'--state-dir',state,'--runtime','local','--wait','--json'];
    const child=spawn(process.execPath,args,{stdio:['ignore','pipe','pipe']});
    let output='', stderr='';

    child.stdout.on('data',c=>output+=c); child.stderr.on('data',c=>stderr+=c);
    const closed=new Promise<number|null>((ok,fail)=>{child.once('error',fail);child.once('close',ok);});
    const execution=join(state,digest({requestId:signal}),'execution');
    let pid=0;

    try {
      for(let i=0;i<500;i++) {
        pid=Number(await readFile(join(execution,'quiet.pid'),'utf8').catch(()=>''));

        if(pid) break;

        await new Promise(ok=>setTimeout(ok,20));
      }

      assert(pid,'quiet check must actually start before interruption');
      child.kill(signal);
      assert.equal(await closed,1,stderr);
      const record=JSON.parse(output);

      assert.equal(record.state,'canceled');
      const native=JSON.parse(await readFile(join(execution,'engine-output.json'),'utf8'));

      assert.equal(native.interruption,signal); assert.equal(native.stopped,true);

      // Linux may retain a reparented zombie until PID 1 reaps it. A zombie is
      // settled (cannot execute), not evidence of a running owned descendant.
      const settled=async()=>{
        try { return /\) Z /.test(await readFile('/proc/'+pid+'/stat','utf8')); }
         // procfs can report ESRCH if the process exits during the read, as
         // well as ENOENT when its directory has already disappeared.
         catch(e:any) { if(e.code==='ENOENT'||e.code==='ESRCH') return true;

          throw e; }
      };

      for(let i=0;i<100 && !await settled();i++) await new Promise(ok=>setTimeout(ok,20));
      assert(await settled(),'owned check must be absent or exited');
      assert(!(await readdir(state)).some(f=>f.endsWith('.lock')));
      const retry=await exec(process.execPath,args).catch(e=>e);

      assert.equal(JSON.parse(retry.stdout).runId,record.runId);
      assert.equal(await readFile(join(execution,'quiet.pid'),'utf8'),String(pid));
    } finally { child.kill('SIGKILL');

      if(pid) try {process.kill(pid,'SIGKILL');} catch {} }
  }
}));
test('graph-authored Pi roles and input fanout validate through the same entry; authority fails closed',async()=>temporary(async root=>{
  await mkdir(join(root,'fixtures/portable'),{recursive:true});
  for(const name of ['text-one.yml','text-team.yml','text.md']) await copyFile(new URL(`../fixtures/portable/${name}`,import.meta.url),join(root,'fixtures/portable',name));
  const git=async(args:string[]) => (await exec('git',args,{cwd:root})).stdout.trim();

  await git(['init','-q']); await git(['add','.']); await git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','text fixture']);
  const commit=await git(['rev-parse','HEAD']);
  const binding={repository:'owner/repo',checkout:root,workspace:request().workspace,capabilities:['pi-text']};

  for(const name of ['text-one.yml','text-team.yml']) {
    const r=validateRequest({...request(),workflow:{repository:'owner/repo',commit,path:`fixtures/portable/${name}`},
      inputs:name==='text-one.yml'?{message:'portable'}:{message:'portable',roles:'["skeptic","writer","arbitrary-author-role"]'},policy:{capabilities:['pi-text'],timeoutSeconds:30}});
    const prepared=await prepare(r,binding);

    assert.equal(prepared.graph.workflow.id,name==='text-one.yml'?'author-text':'author-text-team');
    await assert.rejects(prepare(r,{...binding,capabilities:[]}),/authorized/);
    const config=join(root,'config.json'),input=join(root,'request.json');

    await writeFile(config,JSON.stringify(binding)); await writeFile(input,JSON.stringify(r));
    const valid=await exec(process.execPath,['--experimental-strip-types',new URL('../../../packages/workflow-runtime/src/workflow-cli.ts',import.meta.url).pathname,'validate','--request',input,'--config',config,'--json']);

    assert.equal(JSON.parse(valid.stdout).valid,true); // no model dispatch

    if(name==='text-team.yml') await assert.rejects(prepare({...r,inputs:{...r.inputs,roles:'[{}]'}},binding),/fanout roles/);
  }
}));
test('Spec Kit schedules fanout of existing command capability without graph-ID changes',async()=>temporary(async root=>{
  const base={request:validateRequest(request()),files:[{path:'fixtures/pass.test.mjs',content:"import {test} from 'node:test'; test('fanout check',()=>{});"}],definitionDigest:'fixture',engine:(await import('../../../packages/workflow-runtime/src/execution-contract.ts')).engine,
    graph:{schema_version:'1.0',workflow:{id:'author-fanout',name:'Fanout',version:'0.1.0'},steps:[{id:'team',type:'fan-out',items:['first','second','third'],max_concurrency:3,step:{id:'check',type:'capability',adapter:'node-test',file:'fixtures/pass.test.mjs'}}]}};
  const result=await executePrepared(base,join(root,'execution'));

  assert.equal(result.state,'completed');
  const native=JSON.parse(await readFile(join(root,'execution','engine-output.json'),'utf8'));
  const history=JSON.parse(native.stdout);

  assert.equal(history.status,'completed');
  const runsDir=join(root,'execution','.specify/workflows/runs');
  const [run]=await readdir(runsDir);
  const files=await readdir(join(runsDir,run));
  const records=await Promise.all(files.filter(f=>f.endsWith('.json')).map(async f=>JSON.parse(await readFile(join(runsDir,run,f),'utf8'))));

  assert(records.some(r=>r.status==='completed' && Object.keys(r.step_results ?? {}).length===4),JSON.stringify(records));
}));

test('wait enforces recorded transport for active and all terminal states, including zero timeout',async()=>temporary(async root=>{
  const runs=new Runs(root);
  const provider:Provider={runtime:'recorded',async launch(){return {id:'one'};},async status(){throw Error('must not observe');},async cancel(){throw Error('must not cancel');}};
  const r=await runs.launch(request(),provider);

  for(const state of ['queued','completed','failed','canceled'] as const) {
    r.state=state; await runs.save(r);
    for(const seconds of [0,1]) await assert.rejects(runs.wait(r.runId,{...provider,runtime:'wrong'},seconds),/Transport mismatch/);

    if(state!=='queued') assert.equal((await runs.wait(r.runId,provider,0)).outcome,state);
  }
}));

test('common pinned-source CLI executes Pi graphs and retains native roles, failures and owned interruption without replay', {timeout:180000},async()=>temporary(async root=>{
  const {createServer}=await import('node:http');
  const checkout=join(root,'source');

  await mkdir(join(checkout,'fixtures/portable'),{recursive:true});
  for(const name of ['text-one.yml','text-team.yml','text.md']) await copyFile(new URL(`../fixtures/portable/${name}`,import.meta.url),join(checkout,'fixtures/portable',name));
  const git=async(args:string[]) => (await exec('git',args,{cwd:checkout})).stdout.trim();

  await git(['init','-q']); await git(['add','.']); await git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','text fixture']);
  const commit=await git(['rev-parse','HEAD']);
  const config=join(root,'config.json'),input=join(root,'request.json'),state=join(root,'state');

  await writeFile(config,JSON.stringify({repository:'owner/repo',checkout,workspace:request().workspace,capabilities:['pi-text']}));
  // Dirty content cannot substitute for the pinned prompt or graph.
  await writeFile(join(checkout,'fixtures/portable/text.md'),'DIRTY PROMPT MUST NOT EXECUTE');
  let mode='stop'; const calls:any[]=[];

  let arrived:()=>void=()=>{};

  const server=createServer(async(req,res)=>{
    let body='';

    for await(const part of req) body+=part;
    const payload=JSON.parse(body);

    calls.push(payload); arrived();

    if(mode==='quiet') return;

    res.writeHead(200,{'content-type':'text/event-stream'});
    const content=mode==='overflow'?'x'.repeat(2_100_000):'Synthetic native completion';

    for(const chunk of [
      {choices:[{index:0,delta:{role:'assistant',content},finish_reason:null}]},
      {choices:[{index:0,delta:{},finish_reason:mode==='length'?'length':'stop'}],usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}}
    ]) res.write(`data: ${JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model:'fixture-model',...chunk})}\n\n`);
    res.end('data: [DONE]\n\n');
  });

  await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));
  const env={...process.env,INFERENCE_BASE_URL:`http://127.0.0.1:${(server.address() as any).port}/v1`,INFERENCE_API_KEY:'fixture-key',WORKFLOW_MODEL:'fixture-model',CF_ACCESS_CLIENT_ID:'fixture-client',CF_ACCESS_CLIENT_SECRET:'fixture-secret',GITHUB_TOKEN:'must-not-reach-pi',AWS_SECRET_ACCESS_KEY:'must-not-reach-pi',QRSPI_TOOL_SOCKET:'must-not-reach-pi',QRSPI_TOOL_TOKEN:'must-not-reach-pi'};
  const cli=new URL('../../../packages/workflow-runtime/src/workflow-cli.ts',import.meta.url).pathname;
  const args=['--experimental-strip-types',cli,'run','--request',input,'--config',config,'--state-dir',state,'--runtime','local','--wait','--json'];

  const invoke=async()=> { try { return {code:0,...await exec(process.execPath,args,{env,maxBuffer:1_000_000})}; } catch(e:any) { return e; } };

  const sessions=async(execution:string)=>Promise.all((await readdir(join(execution,'pi-sessions'))).map(async id=>{
    const dir=join(execution,'pi-sessions',id);

    return {dir,identity:JSON.parse(await readFile(join(dir,'identity.json'),'utf8'))};
  }));

  const settled=async(pid:number)=>{
    try { return /\) Z /.test(await readFile(`/proc/${pid}/stat`,'utf8')); }
    catch(e:any) { if(e.code==='ENOENT') return true;

      throw e; }
  };

  const descendants=async(pid:number):Promise<number[]>=>{
    const children=(await readFile(`/proc/${pid}/task/${pid}/children`,'utf8').catch(()=>'' )).trim().split(/\s+/).filter(Boolean).map(Number);

    return [pid,...(await Promise.all(children.map(descendants))).flat()];
  };

  try {
    for(const scenario of ['one','team','length','overflow','SIGINT','SIGTERM']) {
      mode=scenario==='length'?'length':scenario==='overflow'?'overflow':scenario.startsWith('SIG')?'quiet':'stop';
      const team=scenario==='team',roles=team?['skeptic','writer','arbitrary-author-role']:['analyst'];
      const r={...request(),requestId:scenario,workflow:{repository:'owner/repo',commit,path:`fixtures/portable/${team?'text-team':'text-one'}.yml`},inputs:team?{message:'portable payload',roles:JSON.stringify(roles)}:{message:'portable payload'},policy:{capabilities:['pi-text'],timeoutSeconds:40}};

      await writeFile(input,JSON.stringify(r));
      const execution=join(state,digest({requestId:scenario}),'execution');
      const before=calls.length;
      let result:any;

      if(mode!=='quiet') result=await invoke();
      else {
        const arrival=new Promise<void>(ok=>arrived=ok);
        const child=spawn(process.execPath,args,{env,stdio:['ignore','pipe','pipe']});
        let stdout='',stderr='';

        child.stdout.on('data',c=>stdout+=c); child.stderr.on('data',c=>stderr+=c);
        const closed=new Promise<number|null>((ok,fail)=>{child.once('error',fail);child.once('close',ok);});
        let owned:number[]=[];

        try {
          await Promise.race([arrival,new Promise<never>((_,fail)=>setTimeout(()=>fail(Error('inference did not start')),20000).unref())]);
          const [session]=await sessions(execution);

          owned=await descendants(session.identity.launcherPid);
          assert(owned.length>=3,'actual adapter, pi-launch and native Pi must be alive');

          for(const pid of owned) {
            const vars=(await readFile(`/proc/${pid}/environ`,'utf8')).split('\0');

            assert(!vars.some(v=>/^(GITHUB_TOKEN|AWS_SECRET_ACCESS_KEY|QRSPI_TOOL_SOCKET|QRSPI_TOOL_TOKEN)=/.test(v)),'host credentials and bridge authority must be absent');
          }

          child.kill(scenario as NodeJS.Signals);
          result={code:await closed,stdout,stderr};
          for(let i=0;i<100 && !(await Promise.all(owned.map(settled))).every(Boolean);i++) await new Promise(ok=>setTimeout(ok,20));
          assert((await Promise.all(owned.map(settled))).every(Boolean),'all observed owned Pi descendants must settle');
        } finally { child.kill('SIGKILL');

          for(const pid of owned) if(!await settled(pid)) try {process.kill(pid,'SIGKILL');} catch {} }
      }

      const success=scenario==='one'||team;

      assert.equal(result.code,success?0:1,result.stderr);
      const record=JSON.parse(result.stdout);

      assert.equal(record.state,success?'completed':mode==='quiet'?'canceled':'failed');
      assert.equal(record.methodologyAcceptance,null); assert(record.evidence.durationMs>0);
      const actual=await sessions(execution);

      assert.equal(actual.length,roles.length);
      assert.deepEqual(actual.map(s=>s.identity.role as string).sort(),roles.sort());
      assert.equal(new Set(actual.map(s=>s.identity.id)).size,roles.length);

      for(const s of actual) {
        assert.deepEqual(s.identity.tools,[]);
        const native=(await readFile(join(s.dir,'session.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));

        if(success||scenario==='length') {
          const assistant=native.filter(row=>row.type==='message'&&row.message?.role==='assistant');

          assert(assistant.length); assert.equal(assistant.at(-1).message.stopReason,success?'stop':'length');
        }

        if(mode!=='quiet') {
          const output=JSON.parse(await readFile(join(s.dir,'output.json'),'utf8'));

          assert.equal(output.truncated,scenario==='overflow');

          if(success) {
            const verification=JSON.parse(output.stdout.trim().split('\n').at(-1));

            // output.json is native Pi stdout, not the hook's verification result.
            assert(verification,'native process output must be retained');
          }
        }
      }

      const observed=calls.slice(before);

      assert.equal(observed.length,roles.length,'failed or interrupted inference must not replay');

      for(const payload of observed) {
        assert.equal(payload.model,'fixture-model'); assert.equal((payload.tools??[]).length,0);
        const messages=JSON.stringify(payload.messages);

        assert(messages.includes('portable payload')); assert(!messages.includes('DIRTY PROMPT'));
        assert(roles.some(role=>messages.includes(`graph-assigned ${role}`)));
        assert(messages.includes('No tools or delegation are authorized'));
      }

      const output=JSON.parse(await readFile(join(execution,'engine-output.json'),'utf8'));

      assert.equal(output.exceeded,false); assert.equal(output.stopped,mode==='quiet');

      if(success) {
        assert.equal(JSON.parse(output.stdout).status,'completed');
        const runsDir=join(execution,'.specify/workflows/runs');
        const [run]=await readdir(runsDir);
        const histories=await readdir(join(runsDir,run));
        const records=await Promise.all(histories.filter(f=>f.endsWith('.json')).map(async f=>JSON.parse(await readFile(join(runsDir,run,f),'utf8'))));

        assert(records.some(h=>h.status==='completed' && Object.keys(h.step_results??{}).length===(team?4:1)));
        assert(JSON.stringify(records).includes('nativeVerified'), 'Spec Kit must retain the hook verification receipt');
      }

      if(mode==='quiet') assert.equal(output.interruption,scenario);

      assert.equal(record.evidence.cleanup.engineClosed,true);
      assert(!(await readdir(state)).some(f=>f.endsWith('.lock')));
      const retry=await invoke();

      assert.equal(JSON.parse(retry.stdout).runId,record.runId); assert.equal(calls.length,before+roles.length);
      assert.deepEqual((await sessions(execution)).map(s=>s.identity.id as string).sort(),actual.map(s=>s.identity.id as string).sort());
    }
  } finally { server.closeAllConnections(); await new Promise<void>(ok=>server.close(()=>ok())); }
}));
