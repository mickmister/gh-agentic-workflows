import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, copyFile, writeFile, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { Runs, type Provider } from '../src/run-observations.ts';
import { validateRequest, type Request } from '../src/execution-contract.ts';
import { dispatch, parseOperation, type Host, type Result } from '../src/workflow-operation.ts';
import { localHost } from '../src/workflow-operation-local.ts';
import { cli } from '../../../.github/integrations/workflows/workflow-cli.ts';
import { mcp, protocolVersion } from '../../../.github/integrations/workflows/workflow-mcp.ts';

const exec = promisify(execFile);
const envelope = (operation: string, rest = {}) => ({schemaVersion:1,operationId:'call-1',operation,...rest});
const request = (): Request => validateRequest({schemaVersion:1,requestId:'request-1',mode:'workflow',workflow:{repository:'owner/repo',commit:'a'.repeat(40),path:'one.yml'},inputs:{message:'portable'},workspace:{handle:'test',ref:'bound-1'},sources:[],policy:{capabilities:['execute-tests'],timeoutSeconds:30}});

async function temporary(action: (root: string)=>Promise<void>) {
  const root = await mkdtemp(join(homedir(),'operation-test-'));

  try { await action(root); } finally { await rm(root,{recursive:true,force:true}); }
}

function value(result: Result): any { assert(result.ok,JSON.stringify(result));

  return result.value; }

async function viaMcp(op: unknown, host: Host): Promise<Result> {
  const response: any = await mcp({jsonrpc:'2.0',id:17,method:'tools/call',params:{name:'workflow_operation',arguments:op}},host);

  assert.equal(response.id,17); assert.equal(response.result.content[0].type,'text');
  const outcome = JSON.parse(response.result.content[0].text);

  assert.equal(response.result.isError,!outcome.ok);

  return outcome;
}

async function parity(op: unknown, host: Host) {
  const direct = await dispatch(op,host);

  assert.deepEqual(await cli(JSON.stringify(op),host),direct);
  assert.deepEqual(await viaMcp(op,host),direct);

  return direct;
}

test('strict envelopes, exact identities, unknown fields and malformed inputs reject across adapters',async()=>temporary(async root=>{
  const host = localHost(root);

  for(const op of [null,[],{},envelope('future'),envelope('list',{extra:true}),{...envelope('list'),schemaVersion:2},{...envelope('list'),operationId:['coercion']},envelope('describe',{name:'future'}),envelope('status',{runId:'../outside'}),envelope('wait',{runId:'a'.repeat(64),timeoutSeconds:-1}),envelope('wait',{runId:'a'.repeat(64),timeoutSeconds:'3'}),envelope('run',{runtime:'local',request:{...request(),mode:'task'}}),envelope('run',{runtime:'local',request:{...request(),workflow:{...request().workflow,commit:'main'}}}),envelope('validate',{request:{...request(),workspace:{...request().workspace,unknown:true}}})]) {
    assert.throws(()=>parseOperation(op));
    const response=await parity(op,host);

    assert(!response.ok); assert.equal(response.error.code,'INVALID'); assert.equal(response.operationId,null);
  }

  assert.deepEqual(await cli('{',host),await dispatch(null,host));
}));
test('discovery reports configured support and explicit unavailable features, never a workflow registry',async()=>temporary(async root=>{
  const host=localHost(root);
  const discovery=value(await parity(envelope('list'),host));

  assert.equal(discovery.runtime,null); assert.deepEqual(discovery.capabilities,[]);
  for(const name of ['run','validate','status','wait','cancel','task']) assert.equal(discovery.operations.find((o:any)=>o.name===name).supported,false);
  assert.equal(discovery.browser,false); assert.equal(discovery.githubActions,false); assert.equal(discovery.docker,false);
  assert.equal(value(await parity(envelope('describe',{name:'task'}),host)).supported,false);

  for(const op of [envelope('task',{task:'choose for me'}),envelope('run',{runtime:'docker',request:request()}),envelope('wait',{runId:'a'.repeat(64),timeoutSeconds:0})]) {
    const result=await parity(op,host);

    assert(!result.ok); assert.equal(result.error.code,'UNSUPPORTED');
  }

  const configured=localHost(root,{repository:'owner/repo',checkout:root,workspace:request().workspace,capabilities:['execute-tests','pi-native']});

  assert.deepEqual(value(await parity(envelope('list'),configured)).capabilities,['execute-tests']);
}));
test('same durable lifecycle: idempotency, uncertain dispatch reconciliation, cancellation and observation-only timeout',async()=>temporary(async root=>{
  const runs = new Runs(root); let effects=0, observations=0, cancels=0, state:any='running', failLaunch=false;
  const provider: Provider = {runtime:'test-provider',async launch(record) {
    effects++; assert.equal((await runs.read(record.runId)).state,'dispatching');

    if(failLaunch) throw Error('possibly dispatched');

      return {id:'native-id',url:'https://example.invalid/run'};
  },async status(record) { observations++;

      return {state,provider:record.provider}; },async cancel() { cancels++; }};
  const host: Host = {runs,execution:{provider,cancel:true,capabilities:['execute-tests'],async validate(r) { return validateRequest(r); }}};
  const op=envelope('run',{runtime:provider.runtime,request:request()});
  const r=value(await parity(op,host));

  assert.equal(effects,1); assert.equal(r.methodologyAcceptance,null); assert.equal(r.provider.id,'native-id');
  const conflict=await parity(envelope('run',{runtime:provider.runtime,request:{...request(),inputs:{message:'different'}}}),host);

  assert(!conflict.ok); assert.equal(conflict.error.code,'CONFLICT'); assert.equal(effects,1);
  value(await parity(envelope('inspect',{runId:r.runId}),host)); assert.equal(observations,0);
  const timed=value(await parity(envelope('wait',{runId:r.runId,timeoutSeconds:0}),host));

  assert.equal(timed.outcome,'timeout'); assert.equal(cancels,0); assert.equal(observations,0);
  const canceled=value(await dispatch(envelope('cancel',{runId:r.runId}),host));

  assert.equal(canceled.state,'running'); assert.equal(canceled.cancellationRequested,true); assert.equal(cancels,1);
  state='canceled'; value(await dispatch(envelope('status',{runId:r.runId}),host));
  await parity(envelope('cancel',{runId:r.runId}),host); assert.equal(cancels,1);
  assert.equal(value(await parity(envelope('wait',{runId:r.runId,timeoutSeconds:0}),host)).outcome,'canceled');
  failLaunch=true;
  const uncertain=value(await parity(envelope('run',{runtime:provider.runtime,request:{...request(),requestId:'uncertain'}}),host));

  assert.equal(uncertain.state,'uncertain'); assert.equal(effects,2);
  state='completed'; const reconciled=value(await dispatch(envelope('status',{runId:uncertain.runId}),host));

  assert.equal(reconciled.state,'completed'); assert.equal(effects,2);
  const mismatch={...host,execution:{...host.execution!,provider:{...provider,runtime:'wrong'}}};
  const wrong=await parity(envelope('wait',{runId:r.runId,timeoutSeconds:0}),mismatch);

  assert(!wrong.ok); assert.equal(wrong.error.code,'FAILED');
  const unsupported=await dispatch(envelope('run',{runtime:'github-actions',request:{...request(),requestId:'no-fallback'}}),host);

  assert(!unsupported.ok); assert.equal(unsupported.error.code,'UNSUPPORTED'); assert.equal(effects,2);
}));
test('provider errors are private and no launch happens after failed host authorization',async()=>temporary(async root=>{
  const runs=new Runs(root); let effects=0;
  const provider: Provider={runtime:'fake',async launch(){effects++;

      return {id:'x'};},async status(){throw Error('SECRET');},async cancel(){throw Error('SECRET');}};
  const host: Host={runs,execution:{provider,cancel:false,capabilities:[],async validate(){throw Error('SECRET');}}};
  const result=await parity(envelope('run',{runtime:'fake',request:request()}),host);

  assert(!result.ok); assert(!JSON.stringify(result).includes('SECRET')); assert.equal(effects,0);
  const r=await runs.launch(request(),provider);
  const canceled=await parity(envelope('cancel',{runId:r.runId}),host);

  assert(!canceled.ok); assert.equal(canceled.error.code,'UNSUPPORTED');
  assert.equal((await runs.read(r.runId)).cancellationRequested,undefined);
  const status=await parity(envelope('status',{runId:r.runId}),host);

  assert(!status.ok); assert(!JSON.stringify(status).includes('SECRET'));
}));
test('MCP negotiation, strict framing fields, notifications and discovery are bounded',async()=>temporary(async root=>{
  const host=localHost(root);
  const initialized:any=await mcp({jsonrpc:'2.0',id:'init',method:'initialize',params:{protocolVersion,capabilities:{},clientInfo:{name:'test',version:'1'}}},host);

  assert.equal(initialized.result.protocolVersion,protocolVersion);
  assert.deepEqual(initialized.result.capabilities,{tools:{listChanged:false}});
  const listed:any=await mcp({jsonrpc:'2.0',id:1,method:'tools/list'},host);

  assert.equal(listed.result.tools.length,1);
  assert.equal(listed.result.tools[0].inputSchema.oneOf.length,11);
  assert.equal(await mcp({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:17}},host),undefined);
  for(const input of [{jsonrpc:'1.0',id:1,method:'ping'},{jsonrpc:'2.0',id:[],method:'ping'},{jsonrpc:'2.0',id:1,method:'ping',extra:true},{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'other',arguments:{}}},{jsonrpc:'2.0',id:1,method:'resources/list'}]) assert((await mcp(input,host) as any).error);
}));

async function processInput(file: string, args: string[], input: string, splitUtf8 = false) {
  // Acknowledge actual child-side raw input chunks, not elapsed time: each next write
  // waits until the previous chunk was delivered, even on a busy test runner.
  // The preload observes push before UTF-8 decoding, including buffered partial
  // characters, without putting stdin into flowing mode.
  const observer = "const push=process.stdin.push; process.stdin.push=function(chunk,...args){ const result=push.call(this,chunk,...args); if(chunk!==null) process.send('chunk'); return result; };";
  const child=spawn(process.execPath,[...(splitUtf8 ? ['--import','data:text/javascript,'+encodeURIComponent(observer)] : []),'--experimental-strip-types',new URL(file,import.meta.url).pathname,...args],{stdio:splitUtf8 ? ['pipe','pipe','pipe','ipc'] : ['pipe','pipe','pipe']});

  assert(child.stdin && child.stdout && child.stderr);
  const stdin=child.stdin;
  let stdout='',stderr='';

  child.stdout.on('data',part=>stdout+=part); child.stderr.on('data',part=>stderr+=part);
  const closed=new Promise<number|null>((ok,fail)=>{child.once('error',fail);child.once('close',ok);});

  try {
    if(splitUtf8) {
      const bytes=Buffer.from(input); let start=0;

      for(let i=1;i<bytes.length;i++) {
        // Every continuation byte starts a new write, splitting 2/3/4-byte
        // characters at every internal boundary without changing the JSON bytes.
        if((bytes[i] & 0xc0) !== 0x80) continue;

        await new Promise<void>((ok,fail)=>{
          const onMessage=()=>{ cleanup(); ok(); };

          const onClose=()=>{ cleanup(); fail(Error('Child closed before consuming chunk')); };

          const cleanup=()=>{ child.off('message',onMessage); child.off('close',onClose); };

          child.once('message',onMessage); child.once('close',onClose);
          stdin.write(bytes.subarray(start,i));
        });
        start=i;
      }

      stdin.end(bytes.subarray(start));
    } else stdin.end(input);

    return {code:await closed,stdout,stderr};
  } finally { if(child.connected) child.disconnect();

    if(child.exitCode === null) child.kill(); }
}

test('real CLI and newline stdio MCP expose the identical contract and exit/error behavior',async()=>temporary(async root=>{
  const args=['--state-dir',join(root,'state')];
  const op=envelope('list');
  const cliResult=await processInput('../../../.github/integrations/workflows/workflow-cli.ts',args,JSON.stringify(op));

  assert.equal(cliResult.code,0,cliResult.stderr);
  const mcpResult=await processInput('../../../.github/integrations/workflows/workflow-mcp.ts',args,JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'workflow_operation',arguments:op}})+'\n');

  assert.equal(mcpResult.code,0,mcpResult.stderr);
  assert.deepEqual(JSON.parse(cliResult.stdout),JSON.parse(JSON.parse(mcpResult.stdout).result.content[0].text));
  const bad=await processInput('../../../.github/integrations/workflows/workflow-cli.ts',args,JSON.stringify({...op,extra:true}));

  assert.equal(bad.code,1); assert.equal(JSON.parse(bad.stdout).error.code,'INVALID');
  const malformed=await processInput('../../../.github/integrations/workflows/workflow-mcp.ts',args,'{\n');

  assert.equal(JSON.parse(malformed.stdout).error.code,-32700);
}));
test('split UTF-8 process input preserves operation/request identity, payload and durable idempotency across adapters', {timeout:120000},async()=>temporary(async root=>{
  const checkout=join(root,'source');

  await mkdir(join(checkout,'fixtures/portable'),{recursive:true});
  await copyFile(new URL('../../../tests/conformance/fixtures/portable/one.yml',import.meta.url),join(checkout,'fixtures/portable/one.yml'));
  const message='café-漢字-🌍';

  await writeFile(join(checkout,'fixtures/portable/check.test.mjs'),
    `import { readFileSync } from 'node:fs'; import assert from 'node:assert/strict'; assert.equal(JSON.parse(readFileSync('inputs.json','utf8')).message,${JSON.stringify(message)});`);
  const git=async(args:string[]) => (await exec('git',args,{cwd:checkout})).stdout.trim();

  await git(['init','-q']); await git(['add','.']); await git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','unicode fixture']);
  const commit=await git(['rev-parse','HEAD']);
  const binding={repository:'owner/repo',checkout,workspace:request().workspace,capabilities:['execute-tests']};
  const config=join(root,'config.json');

  await writeFile(config,JSON.stringify(binding));
  const state=join(root,'state'), host=localHost(state,binding);
  const args=['--state-dir',state,'--config',config];
  const req={...request(),requestId:'request-café-漢-🌍',inputs:{message},workflow:{repository:'owner/repo',commit,path:'fixtures/portable/one.yml'}};
  const op={...envelope('run',{runtime:'local',request:req}),operationId:'call-café-漢-🌍'};
  const first=await processInput('../../../.github/integrations/workflows/workflow-cli.ts',args,JSON.stringify(op),true);

  assert.equal(first.code,0,first.stderr);
  const outcome=JSON.parse(first.stdout), record=value(outcome);

  assert.equal(outcome.operationId,op.operationId);
  assert.equal(record.requestId,req.requestId); assert.deepEqual(record.request,req);
  assert.deepEqual(JSON.parse(await readFile(join(state,record.runId,'execution/inputs.json'),'utf8')),req.inputs);
  assert.deepEqual(await dispatch(op,host),outcome);
  const unsplit=await processInput('../../../.github/integrations/workflows/workflow-cli.ts',args,JSON.stringify(op));

  assert.equal(unsplit.code,0,unsplit.stderr); assert.deepEqual(JSON.parse(unsplit.stdout),outcome);
  const throughMcp=await processInput('../../../.github/integrations/workflows/workflow-mcp.ts',args,JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'workflow_operation',arguments:op}})+'\n',true);

  assert.equal(throughMcp.code,0,throughMcp.stderr);
  assert.deepEqual(JSON.parse(JSON.parse(throughMcp.stdout).result.content[0].text),outcome);
  assert.equal(value(await dispatch(envelope('status',{runId:record.runId}),host)).state,'completed');
  // The stream limit remains a byte bound, not a JavaScript character count.
  const oversized=await processInput('../../../.github/integrations/workflows/workflow-cli.ts',args,JSON.stringify(envelope('task',{task:'é'.repeat(64000)})));

  assert.equal(oversized.code,1); assert.equal(JSON.parse(oversized.stdout).error.code,'FAILED');
}));
test('operation adapters validate and run real pinned Spec Kit command graph; dirty source cannot override pins', {timeout:120000},async()=>temporary(async root=>{
  const checkout=join(root,'source');

  await mkdir(join(checkout,'fixtures/portable'),{recursive:true});
  for(const name of ['one.yml','check.test.mjs']) await copyFile(new URL(`../../../tests/conformance/fixtures/portable/${name}`,import.meta.url),join(checkout,'fixtures/portable',name));
  const git=async(args:string[]) => (await exec('git',args,{cwd:checkout})).stdout.trim();

  await git(['init','-q']); await git(['add','.']); await git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture']);
  const commit=await git(['rev-parse','HEAD']);
  const binding={repository:'owner/repo',checkout,workspace:request().workspace,capabilities:['execute-tests']};
  const host=localHost(join(root,'state'),binding);
  const req={...request(),workflow:{repository:'owner/repo',commit,path:'fixtures/portable/one.yml'}};

  await writeFile(join(checkout,'fixtures/portable/one.yml'),'dirty invalid graph');
  assert.equal(value(await parity(envelope('validate',{request:req}),host)).valid,true);
  const launched=value(await parity(envelope('run',{runtime:'local',request:req}),host));

  assert.equal(launched.state,'queued');
  const finished=value(await viaMcp(envelope('status',{runId:launched.runId}),host));

  assert.equal(finished.state,'completed'); assert.equal(finished.evidence.checks.length,1); assert.equal(finished.methodologyAcceptance,null);
  assert.equal(value(await parity(envelope('inspect',{runId:launched.runId}),host)).state,'completed');
  assert.equal(value(await parity(envelope('wait',{runId:launched.runId,timeoutSeconds:0}),host)).outcome,'completed');
  const denied=await dispatch(envelope('validate',{request:req}),localHost(join(root,'denied'),{...binding,capabilities:[]}));

  assert(!denied.ok);
}));
