import {mkdir} from 'node:fs/promises';
import {Documents,protocol,publish} from './documents.ts';
import {assert,type Pin} from './core.ts';
import {object} from './workflow-contract.ts';
export type ReviewPublicationConfig={root:string;protocolRoot:string;workspace:string;seed:unknown};
/** Typed orchestration of the existing production publication operations. Keeps
 * Git v1/v2 authoritative; native-v3 uses its explicit, separate store binding. */
export async function publishReviewPacket(input:any,config:ReviewPublicationConfig) {
  object(input,['request','members','previous'],['request','members']);
  assert(input.request?.workspace===config.workspace && /^[a-z0-9][a-z0-9-]{0,159}$/.test(input.request.request_id),'Review workspace/identity mismatch');
  assert(Array.isArray(input.members) && input.members.length>0 && input.members.length<=8 && new Set(input.members.map((m:any)=>m.id)).size===input.members.length,'Invalid publication members');
  const p=await protocol(config.protocolRoot);
  const placeholder=(resource:string):Pin=>({resource,version_kind:'git-blob',version:'0'.repeat(40),snapshot:'0'.repeat(40)});
  const member=(m:any,pin:Pin)=>m.kind==='document'?{id:m.id,label:m.label,kind:'document',target:pin,...(m.baseline?{baseline:m.baseline}:{})}:{id:m.id,label:m.label,kind:'form',bead_id:m.bead_id,form_id:m.form_id,dsl:pin};
  for(const m of input.members) {
    object(m,['id','label','kind','resource','text','previous','baseline','bead_id','form_id'],['id','label','kind','resource','text']);
    assert(['document','form'].includes(m.kind) && typeof m.text==='string' && Buffer.byteLength(m.text)<=256000 && typeof m.resource==='string' && /^(?:threads|projects|review-requests)\/[\w./-]+$/.test(m.resource) && !m.resource.split('/').includes('..'),'Invalid authored publication member');
    if(m.kind==='form') {const form=p.parseRecord(m.text);assert(form.id===m.form_id && form.task_id===m.bead_id && !form.invalidatedAt,'Form identity mismatch');}
  }
  p.parseReviewRequest(JSON.stringify({...input.request,members:input.members.map((m:any)=>member(m,placeholder(m.resource)))}));
  await mkdir(config.root,{recursive:true,mode:0o700});
  const docs=new Documents(config.root,config.workspace);docs.ready(config.seed);
  const expectedResource=`review-requests/${input.request.request_id}/request.json`;
  if(input.previous) assert(input.previous.resource===expectedResource,'Expected review pin mismatch');
  const existing=docs.call(['documents','list','--workspace',config.workspace,'--prefix',`review-requests/${input.request.request_id}/`,'--all']).resources ?? [];
  const current=existing.find((r:any)=>r.name===expectedResource);
  assert((current?.version ?? undefined)===(input.previous?.version ?? undefined),'Review changed; inspect current revision');
  assert(!existing.some((r:any)=>r.name.startsWith(`review-requests/${input.request.request_id}/responses/`) && !r.name.endsWith('.bead.json')),'Answered reviews require a linked follow-up');
  const members=[];
  for(const m of input.members) {
    if(m.baseline) await docs.pin(m.baseline);
    const pin=await docs.save(m.resource,m.text,m.previous); members.push(member(m,pin));
  }
  const request=p.parseReviewRequest(JSON.stringify({...input.request,members}));
  const result=await publish(config.protocolRoot,docs,request,input.previous);
  return {...result,members};
}
export const reviewPublicationTool={name:'publish_review_request',description:'Publish authored documents/forms and an exact pinned review using the shared production publisher. Supply data, not executable scripts. Preserve request identity on uncertainty. Answered reviews require a linked follow-up.',
  inputSchema:{type:'object',additionalProperties:false,required:['request','members'],properties:{request:{type:'object'},members:{type:'array',minItems:1,maxItems:8,items:{type:'object',required:['id','label','kind','resource','text'],properties:{id:{type:'string'},label:{type:'string'},kind:{enum:['document','form']},resource:{type:'string'},text:{type:'string'},previous:{type:'object'},baseline:{type:'object'},bead_id:{type:'string'},form_id:{type:'string'}},additionalProperties:false}},previous:{type:'object'}}}};
