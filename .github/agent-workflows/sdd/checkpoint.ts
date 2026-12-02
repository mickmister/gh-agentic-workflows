import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {assert, type Pin} from '../../qrspi-hosted/core.ts';
import {object} from '../../qrspi-hosted/workflow-contract.ts';

export type Checkpoint = {schemaVersion:1; workspace:string; workspaceRef:string; engine:string; topic:string;
  bead:string; requestId:string; review:Pin; form:Pin; artifact:Pin; link:string; specification:string};
export function checkpointKey(id:string) {
  assert(/^[a-f0-9]{64}$/.test(id),'Invalid SDD checkpoint identity'); return `sdd/${id}`;
}
export function checkPin(pin:any): asserts pin is Pin {
  object(pin,['resource','version_kind','version','snapshot']);
  assert(typeof pin.resource==='string' && !/[\\%\x00-\x1f]/.test(pin.resource) && pin.resource.split('/').every((p:string)=>p && p!=='.' && p!=='..') &&
    pin.version_kind==='git-blob' && /^[a-f0-9]{40}$/.test(pin.version) && /^[a-f0-9]{40}$/.test(pin.snapshot),'Invalid immutable document pin');
}
export function verifyText(pin:Pin,text:string) {
  checkPin(pin); assert(typeof text==='string' && Buffer.byteLength(text)<=256000,'Invalid pinned content');
  const bytes=Buffer.from(text); assert(createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')===pin.version,'Pinned bytes differ');
}
/** Validate content and authority before any continuation prompt. Do not reduce
 * the response to selected booleans: return the entire immutable submission. */
export async function inspectFeedback(cp:Checkpoint, responsePin:Pin, ports:{read:(pin:Pin,current?:boolean)=>Promise<string>; protocol:any;
  workspace:string;workspaceRef:string;engine:string;reviewers:string[]}) {
  assert(cp?.schemaVersion===1 && cp.workspace===ports.workspace && cp.workspaceRef===ports.workspaceRef && cp.engine===ports.engine,'Checkpoint binding mismatch');
  for(const pin of [cp.review,cp.form,cp.artifact,responsePin]) checkPin(pin);
  assert(responsePin.resource.startsWith(`review-requests/${cp.requestId}/responses/`) && responsePin.resource.endsWith('.json'),'Expected immutable submitted response');
  const load=async(pin:Pin,current=false)=>{const text=await ports.read(pin,current);verifyText(pin,text);return text;};
  const request=ports.protocol.parseReviewRequest(await load(cp.review));
  await load(cp.review,true); await load(cp.form,true); await load(cp.artifact,true);
  assert(request.request_id===cp.requestId && request.workspace===cp.workspace && request.bead_id===cp.bead,'Checkpoint review identity mismatch');
  const members=request.members;
  assert(members.length===2 && members.some((m:any)=>m.kind==='document' && isDeepStrictEqual(m.target,cp.artifact)) &&
    members.some((m:any)=>m.kind==='form' && isDeepStrictEqual(m.dsl,cp.form)),'Checkpoint member mismatch');
  assert(await load(cp.artifact)===cp.specification,'Checkpoint specification differs');
  const response=ports.protocol.parseReviewArtifact(await load(responsePin));
  assert(response.kind==='review-response' && response.request.id===cp.requestId && response.request.version===cp.review.version &&
    response.request.snapshot===cp.review.snapshot && ports.reviewers.includes(response.reviewer),'Wrong, stale, draft or unauthorized feedback');
  await ports.protocol.validateReviewArtifact(request,response,(pin:Pin)=>load(pin));
  assert(response.forms.length===1 && response.forms[0].dsl.version===cp.form.version,'Clarification form must be submitted');
  return {request,response,responsePin};
}
export function stageResult(stage:string,value:any,p:any,bead:string) {
  if(stage==='specify') {
    object(value,['specification','form']);
    assert(typeof value.specification==='string' && value.specification.trim() && value.specification.length<=16000,'Invalid specification');
    // Lossless serialization of two equivalent draft conventions. Never infer
    // answers, remove unknown fields, or coerce single-select questions.
    const draft=structuredClone(value.form);
    if(draft && draft.format===undefined)draft.format='standard';
    if(Array.isArray(draft?.questions))for(const q of draft.questions)if(q.type==='multi-select')q.type='choices';
    if(draft?.additional_notes!==undefined) {
      assert(draft.additional_notes?.type==='textarea' && Array.isArray(draft.questions) && !draft.questions.some((q:any)=>q.id==='additional_notes'),'Ambiguous notes field');
      draft.questions.push({id:'additional_notes',...draft.additional_notes});delete draft.additional_notes;
    }
    const form=p.parseRecord(JSON.stringify(draft));
    assert(form.format==='standard' && form.id==='sdd_clarification' && form.task_id===bead && !form.invalidatedAt && form.questions.some((q:any)=>q.type==='choices'),'Expected clarification form');
    for(const q of form.questions) if(q.type==='choices') for(const c of q.choices)
      assert(c.description && c.prosAndCons?.pros?.length && c.prosAndCons?.cons?.length,'Choices need context and tradeoffs');
    return {...value,form};
  }
  if(stage==='reconcile') {
    object(value,['specification','readyForPlan','rationale']);
    assert(typeof value.specification==='string' && value.specification.trim() && value.specification.length<=16000 &&
      typeof value.readyForPlan==='boolean' && typeof value.rationale==='string' && value.rationale.trim(),'Invalid reconciliation');
    return value;
  }
  assert(stage==='plan','Unknown SDD stage'); object(value,['plan']);
  assert(typeof value.plan==='string' && value.plan.trim() && value.plan.length<=16000,'Invalid plan'); return value;
}
