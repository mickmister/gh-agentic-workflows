import {main} from '../qrspi-hosted/development-main.ts';
import {object, pin, type Request} from '../qrspi-hosted/workflow-contract.ts';
import {assert} from '../qrspi-hosted/core.ts';
import {main as analyze} from '../qrspi-hosted/development-analysis.ts';
/** Policy and acceptance remain local to this workflow. */
export async function run({request,definition,resources}:{request:Request;definition:string;resources?: import("../qrspi-hosted/workflow-resources.ts").WorkflowResource[]}) {
  const {assignment,source,baseCommit}=request.inputs as any;
  object(source,['repository','commit','member']); pin(source);
  assert(/^[a-f0-9]{40}$/.test(baseCommit),'Exact ancestor comparison base required');
  assert(assignment.member===source.member && assignment.publishCandidate!==true && assignment.delivery===undefined,'Review-only source authority mismatch');
  process.env.DEVELOPMENT_REQUEST=JSON.stringify(assignment);
  process.env.ALLOW_SOURCE_EFFECTS='false';
  const result=await main({definition,resources,sources:request.runtime ? request.sources : undefined,reviewBase:baseCommit,candidate:source.commit,sourceRepository:source.repository,request:assignment});
  try { return {...result,...await analyze()}; }
  catch { return {...result,analysis:'failed'}; }
}
