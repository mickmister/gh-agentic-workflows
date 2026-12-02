import {mkdir,writeFile,readFile,chmod} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {command} from '../../../runner/src/process.ts';
import {assert} from '../../qrspi-hosted/core.ts';
import {digest,type Request} from '../../qrspi-hosted/workflow-contract.ts';
import {configurePi,nativeFiles} from '../../qrspi-hosted/pi.ts';
import {PrivateStore} from '../../qrspi-hosted/storage.ts';
import {claimPrivateRecord} from '../../qrspi-hosted/private-claim.ts';
import {Documents,protocol} from '../../qrspi-hosted/documents.ts';
import {checkpointKey,inspectFeedback,type Checkpoint,checkPin} from './checkpoint.ts';
import {recoverSpecification} from './recovery.ts';

export async function run({request,definition}:{request:Request;definition:string}) {
  const input=request.inputs as any, seed=JSON.parse(process.env.NUGS_WORKSPACE_SEED!);
  const store=new PrivateStore(),id=input.checkpoint??digest(input.operation==='recover'?input.failedRequestId:request.requestId),key=checkpointKey(id);
  const home=join(process.env.QRSPI_HOME!,'sdd',digest(request.requestId));
  await mkdir(home,{recursive:true,mode:0o700});
  const docs=new Documents(home,request.workspace.handle),p=await protocol(process.env.GITHUB_ULTIMATE_ROOT!);
  docs.ready(seed);
  let checkpoint:Checkpoint|undefined,feedback:any,recovered:ReturnType<typeof recoverSpecification>|undefined;
  if(input.operation==='continue') {
    checkPin(input.response);
    checkpoint=(await store.read(`${key}/checkpoint.json`))?.value;
    assert(checkpoint,'No retained human checkpoint');
    feedback=await inspectFeedback(checkpoint,input.response,{read:(pin,current)=>docs.pin(pin,current),protocol:p,
      workspace:request.workspace.handle,workspaceRef:request.workspace.ref,engine:request.workflow.commit,
      reviewers:(process.env.DEVELOPMENT_OPERATORS??'').split(',').map(v=>v.trim())});
    // Atomic create is workflow-local: do not rely on PrivateStore's preflight
    // writes for competing continuations. A lost acknowledgement stays fenced.
    await claimPrivateRecord(store,`${key}/continuation-claim.json`,{requestId:request.requestId,response:input.response},AbortSignal.timeout(30000));
  } else if(input.operation==='recover') {
    const sourceKey=`workflows/${digest({requestId:input.failedRequestId})}`;
    const identity=(await store.read(`${sourceKey}/identity.json`))?.value;
    assert(await store.read(`${sourceKey}/failure.json`),'Recovery requires a failed source invocation');
    assert(!await store.read(`${key}/checkpoint.json`) && !await store.read(`${key}/stages/specify.json`),'Inspect already retained results; do not replay publication');
    const archive=(await store.read(`${key}/invocations/${digest(input.failedRequestId)}/native.json`))?.value;
    recovered=recoverSpecification(identity,archive,{requestId:input.failedRequestId,engine:input.failedEngine,
      workspace:request.workspace.handle,workspaceRef:request.workspace.ref});
    const prior=await store.read(`${key}/recovery-claim.json`);
    if(prior) {
      assert(input.failedRecoveryRequestId===prior.value.requestId,'Recovery already claimed; inspect its invocation');
      const previousKey=`workflows/${digest({requestId:input.failedRecoveryRequestId})}`;
      const previous=(await store.read(`${previousKey}/identity.json`))?.value.request;
      assert(previous?.inputs.operation==='recover' && previous.inputs.failedRequestId===input.failedRequestId &&
        previous.workspace.handle===request.workspace.handle && await store.read(`${previousKey}/failure.json`),'Prior recovery not confirmed failed');
    }
    await claimPrivateRecord(store,`${key}/recovery-claim.json`,{requestId:request.requestId,failedRequestId:input.failedRequestId},AbortSignal.timeout(30000),prior?.etag);
    await mkdir(join(home,'results'),{mode:0o700});
    await writeFile(join(home,'results/specify.json'),JSON.stringify(recovered.result),{mode:0o600,flag:'wx'});
  } else assert(input.operation==='start','Unsupported SDD operation');
  const specify=process.env.WORKFLOW_SPECIFY??fileURLToPath(new URL('../../qrspi-spec-kit/.venv/bin/specify',import.meta.url));
  // Install the actual pinned core instructions and this first-party extension.
  await command([specify,'init',home,'--force','--integration','generic','--integration-options=--commands-dir .agent/commands/','--ignore-agent-tools','--non-interactive'],
    {directory:join(home,'setup'),cwd:home,seconds:120});
  await command([specify,'extension','add','--dev',fileURLToPath(new URL('../../../extensions/reviews',import.meta.url))],
    {directory:join(home,'setup'),cwd:home,seconds:120});
  const core=async(name:string)=>readFile(join(home,'.agent/commands',`speckit.${name}.md`),'utf8');
  const prompt=await readFile(new URL('prompts.md',import.meta.url),'utf8');
  const topic=checkpoint?.topic??recovered?.request.inputs.topic??input.topic,bead=checkpoint?.bead??recovered?.request.inputs.bead??input.bead;
  let evidence='';
  if(input.evidence) {checkPin(input.evidence);evidence=await docs.pin(input.evidence);}
  const context=JSON.stringify({topic,bead,evidence,checkpoint:checkpoint??null,feedback:feedback??null});
  await writeFile(join(home,'prompt-inputs.json'),JSON.stringify({context,instructions:prompt,specify_instructions:await core('specify'),
    clarify_instructions:await core('clarify'),plan_instructions:await core('plan')}),{mode:0o600,flag:'wx'});
  const effectiveRequest=recovered?{...request,inputs:{...request.inputs,origin:recovered.request.inputs.origin}}:request;
  await writeFile(join(home,'assignment.json'),JSON.stringify({request:effectiveRequest,key,id,checkpoint,feedback,topic,bead,
    recovery:recovered?{requestId:input.failedRequestId,engine:input.failedEngine}:null}),{mode:0o600,flag:'wx'});
  if(!recovered)await configurePi(home,{setEnvironment:false});
  await chmod(fileURLToPath(new URL('pi-step.ts',import.meta.url)),0o700);
  const yaml=join(home,'workflow.yml');await writeFile(yaml,definition,{mode:0o600});
  // Trusted shell publication retains bootstrap HOME/.gitconfig credentials.
  // Only the Pi adapter switches HOME to its isolated agent directory.
  const env:NodeJS.ProcessEnv={...process.env,PI_CODING_AGENT_DIR:join(home,'pi'),SDD_HOME:home,
    SDD_TIMEOUT_SECONDS:String(request.policy.timeoutSeconds),
    SPECKIT_INTEGRATION_PI_EXECUTABLE:fileURLToPath(new URL('pi-step.ts',import.meta.url)),
    SDD_STEP:fileURLToPath(new URL('step.ts',import.meta.url))};
  const controller=new AbortController(),stop=()=>controller.abort(new Error('SDD workflow interrupted'));
  process.once('SIGTERM',stop);process.once('SIGINT',stop);
  try {
    const args=['workflow','run',yaml,'--json',...['context','instructions','specify_instructions','clarify_instructions','plan_instructions'].flatMap(k=>['--input',`${k}=@sdd-${k}`])];
    const engine=await command([specify,...args],{directory:join(home,'engine'),cwd:home,env,signal:controller.signal,seconds:request.policy.timeoutSeconds});
    assert(JSON.parse(engine.stdout).status==='completed','SDD graph did not settle');
    return JSON.parse(await readFile(join(home,'result.json'),'utf8'));
  } finally {
    process.removeListener('SIGTERM',stop);process.removeListener('SIGINT',stop);
    // Compact stage results/checkpoints are saved before this bounded archive.
    await store.put(`${key}/invocations/${digest(request.requestId)}/native.json`,{files:await nativeFiles(join(home,'pi-sessions')),
      engine:await nativeFiles(join(home,'engine')),state:await nativeFiles(join(home,'.specify/workflows/runs'))}, {create:true},AbortSignal.timeout(30000));
  }
}
