import {assert} from '../../qrspi-hosted/core.ts';
import {verifyNative,jsonOutput} from '../../qrspi-hosted/pi.ts';
import {nativeSessionIds} from '../../qrspi-hosted/session.ts';
/** A retained normally-settled first-stage answer, never a fresh inference. */
export function recoverSpecification(identity:any,archive:any,expected:{requestId:string;engine:string;workspace:string;workspaceRef:string}) {
  const request=identity?.request;
  assert(request?.requestId===expected.requestId && request.workflow.commit===expected.engine &&
    request.workspace.handle===expected.workspace && request.workspace.ref===expected.workspaceRef && request.inputs.operation==='start','Recovery source binding mismatch');
  const files=archive?.files;assert(files && typeof files==='object','Missing retained native files');
  const sessions=Object.entries(files).filter(([name])=>name.endsWith('/session.jsonl'));
  assert(sessions.length===1,'Exactly one retained specification session required');
  const [name,text]=sessions[0] as [string,string],prefix=name.slice(0,-'session.jsonl'.length);
  const output=JSON.parse(files[prefix+'output.json']),allocation=JSON.parse(files[prefix+'identity.json']);
  assert(allocation.role==='specify' && output.code===0 && output.truncated===false,'Retained role did not settle');
  const rows=text.split('\n').filter(Boolean),verification=verifyNative(rows),ids=nativeSessionIds(rows);
  assert(ids.length===1,'Retained native identity missing');
  const last=rows.map(line=>JSON.parse(line)).filter(row=>row.message?.role==='assistant').at(-1).message;
  const content=last.content.filter((part:any)=>part.type==='text').map((part:any)=>part.text).join('\n');
  assert(Buffer.byteLength(content)<=32768,'Retained result exceeds explicit SDD bound');
  return {request,result:{native:{nativeVerified:true,verification,role:'specify',nativeSessionIds:ids,recovered:true},value:jsonOutput(content,true)}};
}
