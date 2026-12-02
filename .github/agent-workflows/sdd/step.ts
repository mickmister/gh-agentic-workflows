import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {assert} from '../../qrspi-hosted/core.ts';
import {Documents,protocol} from '../../qrspi-hosted/documents.ts';
import {PrivateStore} from '../../qrspi-hosted/storage.ts';
import {publishReviewPacket} from '../../qrspi-hosted/review-publication.ts';
import {stageResult,type Checkpoint} from './checkpoint.ts';

export async function runStage(stage:string,options:{home?:string;store?:Pick<PrivateStore,'put'>;
  docs?:Pick<Documents,'ready'|'save'>;protocol?:any;seed?:unknown;publish?:typeof publishReviewPacket}={}) {
const home=options.home??process.env.SDD_HOME!;
assert(['specify','reconcile','plan'].includes(stage),'Invalid workflow-owned stage');
const a=JSON.parse(await readFile(join(home,'assignment.json'),'utf8')),store=options.store??new PrivateStore();
const p=options.protocol??await protocol(process.env.GITHUB_ULTIMATE_ROOT!),workspace=a.request.workspace.handle;
const docs=options.docs??new Documents(home,workspace),seed=options.seed??JSON.parse(process.env.NUGS_WORKSPACE_SEED!);docs.ready(seed);
const publishPacket=options.publish??publishReviewPacket;
const result=JSON.parse(await readFile(join(home,'results',`${stage}.json`),'utf8'));
const value=stageResult(stage,result.value,p,a.bead);
// Save validated useful output before publication or expensive native archival.
await store.put(`${a.key}/stages/${stage}.json`,{...result,rawValue:result.value,value},{create:true});
const local=async(v:unknown)=>writeFile(join(home,'result.json'),JSON.stringify(v),{mode:0o600,flag:'wx'});
if(stage==='specify') {
  const requestId=`sdd-${a.id.slice(0,32)}`,prefix=`threads/${a.bead}/sdd/${a.id}`;
  const publication=await publishPacket({request:{kind:'review-request',schema_version:1,request_id:requestId,revision_id:'specification-01',workspace,
    bead_id:a.bead,related_beads:[],thread:`threads/${a.bead}`,title:'Brownfield trial: specification and clarification',
    purpose:'Resolve requirements before producing a proposed technical plan.',question:'Review the exact specification and answer the clarification form. Discussion is not implementation approval.',
    status:'published',change_kind:'proposal',...(a.request.inputs.origin?{response_effect:a.request.inputs.origin}:{})},members:[
      {id:'specification',label:'Proposed trial specification',kind:'document',resource:`${prefix}/spec.md`,text:value.specification},
      {id:'clarification',label:'Clarification questions',kind:'form',resource:`review-requests/${requestId}/forms/sdd_clarification.json`,text:JSON.stringify(value.form),bead_id:a.bead,form_id:'sdd_clarification'}]},
    {root:home,protocolRoot:process.env.GITHUB_ULTIMATE_ROOT!,workspace,seed});
  const [documentMember,formMember]=publication.members;
  assert('target' in documentMember && documentMember.target && 'dsl' in formMember && formMember.dsl,'Published member types differ');
  const checkpoint:Checkpoint={schemaVersion:1,workspace,workspaceRef:a.request.workspace.ref,engine:a.request.workflow.commit,topic:a.topic,bead:a.bead,requestId,
    review:publication.pin,form:formMember.dsl,artifact:documentMember.target,link:publication.link,specification:value.specification};
  await store.put(`${a.key}/checkpoint.json`,checkpoint,{create:true});
  await local({status:'awaiting-human',checkpoint:a.id,reportUrl:publication.link,review:publication.pin,phaseApproval:false});
} else if(stage==='reconcile') {
  // Preserve the source response pin in the new content; the exact response is
  // also retained privately with all fields, not reduced to an approval bit.
  const text=value.specification+`\n\n## Human feedback provenance\n\n${JSON.stringify(a.feedback.responsePin)}\n`;
  const artifact=await docs.save(`threads/${a.bead}/sdd/${a.id}/reconciled-spec.md`,text);
  await writeFile(join(home,'reconciliation.json'),JSON.stringify({...value,specification:text,artifact,response:a.feedback.responsePin}),{mode:0o600,flag:'wx'});
  console.log(JSON.stringify({readyForPlan:value.readyForPlan}));
  if(!value.readyForPlan) await local({status:'needs-discussion',checkpoint:a.id,reportUrl:a.checkpoint.link,rationale:value.rationale,artifact,phaseApproval:false});
} else {
  const reconciliation=JSON.parse(await readFile(join(home,'reconciliation.json'),'utf8'));
  assert(reconciliation.readyForPlan,'Unresolved feedback cannot proceed to plan');
  const publication=await publishPacket({request:{kind:'review-request',schema_version:1,request_id:`${a.checkpoint.requestId}-plan`,revision_id:'plan-01',workspace,
    bead_id:a.bead,related_beads:[],thread:`threads/${a.bead}`,title:'Brownfield trial: reconciled specification and proposed plan',
    purpose:'Inspect how the exact human feedback changed the specification and proposed technical approach.',
    question:'The plan is proposed, not approved. Review its scope and remaining questions before any implementation.',
    previous_request:a.checkpoint.requestId,status:'published',change_kind:'proposal'},members:[
      {id:'specification',label:'Reconciled specification',kind:'document',resource:reconciliation.artifact.resource,
        previous:reconciliation.artifact,baseline:a.checkpoint.artifact,text:reconciliation.specification},
      {id:'plan',label:'Proposed technical plan',kind:'document',resource:`threads/${a.bead}/sdd/${a.id}/plan.md`,text:value.plan}]},
    {root:home,protocolRoot:process.env.GITHUB_ULTIMATE_ROOT!,workspace,seed});
  const planMember=publication.members[1];assert('target' in planMember && planMember.target,'Published plan missing');
  await local({status:'plan-proposed',checkpoint:a.id,reportUrl:publication.link,plan:planMember.target,specification:reconciliation.artifact,
    response:a.feedback.responsePin,phaseApproval:false});
}
if(stage!=='reconcile')console.log(JSON.stringify({stage,persisted:true}));
}
if(process.argv[1]===fileURLToPath(import.meta.url))await runStage(process.argv[2]);
