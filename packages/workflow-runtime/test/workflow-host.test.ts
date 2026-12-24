import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {prepareHosted,executeHosted} from '../src/workflow-binding.ts';

test('common hosted binding validates pinned resources and shares one deadline across execution and finalization',async()=>{
  const root=await mkdtemp(join(tmpdir(),'hosted-binding-'));
  const git=(...args:string[])=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();

  try {
    await mkdir(join(root,'agent-workflows/qrspi'),{recursive:true});
    await writeFile(join(root,'agent-workflows/probe.ts'),`import {executionTimeoutMs} from ${JSON.stringify(new URL('../../../agent-workflows/qrspi/helpers/execution-policy.ts',import.meta.url).href)};
export async function run({request}){const execution=executionTimeoutMs();await new Promise(ok=>setTimeout(ok,40));const finalization=executionTimeoutMs();if(request.inputs.expire)await new Promise(ok=>setTimeout(ok,1000));return {execution,finalization};}`);
    await writeFile(join(root,'agent-workflows/probe.yml'),`schema_version: '1.0'
x-host:
  module: agent-workflows/probe.ts
  capabilities: [execute-tests]
  inputSchema: {type: object, additionalProperties: false, required: [assignment], properties: {assignment: {type: string}, expire: {type: boolean}}}
workflow: {id: arbitrary-probe, name: Probe}
steps: []
`);
    git('init','--quiet');git('-c','user.name=Fixture','-c','user.email=fixture@example.test','add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','--quiet','-m','Fixture');
    const request={schemaVersion:1,requestId:'hosted-probe',mode:'workflow',workflow:{repository:'owner/engine',commit:git('rev-parse','HEAD'),path:'agent-workflows/probe.yml'},workspace:{handle:'fixture',ref:'ws-'+'b'.repeat(32)},sources:[],inputs:{assignment:'Inspect'},policy:{capabilities:['execute-tests'],timeoutSeconds:1}};
    const prepare=(input:unknown=request)=>prepareHosted(input,root,'owner/engine',['execute-tests']);
    const prepared=await prepare();

    for(const invalid of [{...request,inputs:{assignment:2}},{...request,policy:{...request.policy,capabilities:[]}},{...request,workflow:{...request.workflow,repository:'foreign/engine'}}]) await assert.rejects(prepare(invalid));
    const result=await executeHosted(prepared);

    assert(result.execution>0 && result.execution<=1000);assert(result.finalization<result.execution);assert.equal(process.env.WORKFLOW_EXECUTION_DEADLINE,undefined);
    await assert.rejects(executeHosted(await prepare({...request,inputs:{assignment:'Inspect',expire:true}})),/execution deadline exceeded/);
    assert.equal(process.env.WORKFLOW_EXECUTION_DEADLINE,undefined);
    await writeFile(join(root,'agent-workflows/probe.ts'),'throw Error("dirty code")');
    await assert.rejects(prepare(),/tracked edits/);
  } finally {await rm(root,{recursive:true,force:true});}
});

test('built-in hosted development accepts only its two-reviewer assignment contract',async()=>{
  const root=await mkdtemp(join(tmpdir(),'hosted-development-roster-'));
  const git=(...args:string[])=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();

  try {
    await mkdir(join(root,'agent-workflows/qrspi'),{recursive:true});
    await mkdir(join(root,'.github/qrspi-spec-kit'),{recursive:true});
    await writeFile(join(root,'agent-workflows/development-host.ts'),'export async function run(){throw Error("validation must not dispatch");}');
    await writeFile(join(root,'agent-workflows/qrspi/development.yml'),await readFile(new URL('../../../agent-workflows/qrspi/development.yml',import.meta.url),'utf8'));
    git('init','--quiet');git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','--quiet','-m','Fixture');
    const request={schemaVersion:1,requestId:'development-roster',mode:'workflow',workflow:{repository:'owner/engine',commit:git('rev-parse','HEAD'),path:'agent-workflows/qrspi/development.yml'},workspace:{handle:'fixture',ref:'ws-'+'b'.repeat(32)},sources:[],inputs:{assignment:{reviewers:2}},policy:{capabilities:['pi-native','execute-tests'],timeoutSeconds:60}};

    await prepareHosted(request,root,'owner/engine',['pi-native','execute-tests']);
    await prepareHosted({...request,inputs:{assignment:{}}},root,'owner/engine',['pi-native','execute-tests']);
    for(const reviewers of [1,3,'2']) await assert.rejects(prepareHosted({...request,inputs:{assignment:{reviewers}}},root,'owner/engine',['pi-native','execute-tests']),/inputs do not match/);
  } finally {await rm(root,{recursive:true,force:true});}
});
