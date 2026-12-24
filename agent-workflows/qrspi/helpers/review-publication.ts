import {mkdir,mkdtemp} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Documents,protocol,publish} from './documents.ts';
import { assert } from "../../../packages/workflow-runtime/src/validation.ts";
import { type Pin } from "./workflow-binding.ts";
import {object,digest} from '../../../packages/workflow-runtime/src/execution-contract.ts';
import {publicationScope,type PublicationOptions} from '../../../packages/workflow-runtime/src/publication-command.ts';

export type ReviewPublicationConfig={root:string;protocolRoot:string;workspace:string;seed:unknown};

/** Typed orchestration of the existing production publication operations. Keeps
 * Git v1/v2 authoritative; native-v3 uses its explicit, separate store binding. */
export async function publishReviewPacket(input:any,config:ReviewPublicationConfig,signal?:AbortSignal) {
  return publicationScope({signal},(signal,deadline)=>publishPacket(input,config,{signal,deadline}));
}

async function publishPacket(input:any,config:ReviewPublicationConfig,options:PublicationOptions) {
  object(input,['request','members','previous'],['request','members']);
  assert(input.request?.workspace===config.workspace && /^[a-z0-9][a-z0-9-]{0,159}$/.test(input.request.request_id),'Review workspace/identity mismatch');
  assert(Array.isArray(input.members) && input.members.length>0 && input.members.length<=8 && new Set(input.members.map((m:any)=>m.id)).size===input.members.length,'Invalid publication members');
  const p=await protocol(config.protocolRoot);
  const {reviewOrigin}=await import(pathToFileURL(join(config.protocolRoot,'src/review-origin.ts')).href);
  const placeholder=(resource:string):Pin=>({resource,version_kind:'git-blob',version:'0'.repeat(40),snapshot:'0'.repeat(40)});
  const member=(m:any,pin:Pin)=>m.kind==='document'?{id:m.id,label:m.label,kind:'document',target:pin,...(m.baseline?{baseline:m.baseline}:{})}:{id:m.id,label:m.label,kind:'form',bead_id:m.bead_id,form_id:m.form_id,dsl:pin};

  for(const m of input.members) {
    object(m,['id','label','kind','resource','text','previous','baseline','bead_id','form_id'],['id','label','kind','resource','text']);
    assert(['document','form'].includes(m.kind) && typeof m.text==='string' && Buffer.byteLength(m.text)<=256000 && typeof m.resource==='string' && /^(?:threads|projects|review-requests)\/[\w./-]+$/.test(m.resource) && !m.resource.split('/').includes('..'),'Invalid authored publication member');
    assert(!/^review-requests\/[^/]+\/(?:request\.json(?:\/|$)|responses(?:\/|$))/.test(m.resource) && !m.resource.endsWith('.bead.json'),'Publication members cannot address review control records');

    if(m.kind==='form') {const form=p.parseRecord(m.text);

      assert(form.id===m.form_id && form.task_id===m.bead_id && !form.invalidatedAt,'Form identity mismatch');}
  }

  p.parseReviewRequest(JSON.stringify({...input.request,members:input.members.map((m:any)=>member(m,placeholder(m.resource)))}));
  await mkdir(config.root,{recursive:true,mode:0o700});
  const operationRoot=await mkdtemp(join(config.root,'packet-'));
  const docs=new Documents(operationRoot,config.workspace,options);

  await docs.readyAsync(config.seed);
  const expectedResource=`review-requests/${input.request.request_id}/request.json`;

  if(input.previous) assert(input.previous.resource===expectedResource,'Expected review pin mismatch');

  const existing=(await docs.callAsync(['documents','list','--workspace',config.workspace,'--prefix',`review-requests/${input.request.request_id}/`,'--all'])).resources ?? [];
  const current=existing.find((r:any)=>r.name===expectedResource);

  assert((current?.version ?? undefined)===(input.previous?.version ?? undefined),'Review changed; inspect current revision');
  assert(!existing.some((r:any)=>r.name.startsWith(`review-requests/${input.request.request_id}/responses/`) && !r.name.endsWith('.bead.json')),'Answered reviews require a linked follow-up');
  const members=[];

  for(const m of input.members) {
    if(m.baseline) await docs.pin(m.baseline);

    const pin=await docs.save(m.resource,m.text,m.previous);

    members.push(member(m,pin));
  }

  const priorRequest=input.previous ? p.parseReviewRequest(await docs.pin(input.previous)) : undefined;
  const request=p.parseReviewRequest(JSON.stringify(reviewOrigin({...input.request,created_at:priorRequest?priorRequest.created_at:input.request.created_at??new Date().toISOString(),members},priorRequest,process.env)));
  const result=await publish(config.protocolRoot,docs,request,input.previous);
  const observed=p.parseReviewRequest(await docs.pin(result.pin));

  assert(digest(observed)===digest(request),'Published review readback mismatch');

  return {...result,members};
}

export const reviewPublicationTool={name:'publish_review_request',description:'Publish authored documents/forms and an exact pinned review using the shared production publisher. Supply data, not executable scripts. Preserve request identity on uncertainty. Answered reviews require a linked follow-up.',
  inputSchema:{type:'object',additionalProperties:false,required:['request','members'],properties:{request:{type:'object'},members:{type:'array',minItems:1,maxItems:8,items:{type:'object',required:['id','label','kind','resource','text'],properties:{id:{type:'string'},label:{type:'string'},kind:{enum:['document','form']},resource:{type:'string'},text:{type:'string'},previous:{type:'object'},baseline:{type:'object'},bead_id:{type:'string'},form_id:{type:'string'}},additionalProperties:false}},previous:{type:'object'}}}};
