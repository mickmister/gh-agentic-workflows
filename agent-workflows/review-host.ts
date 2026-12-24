import {main} from './qrspi/helpers/development-main.ts';
import {object, pin, type Request} from '../packages/workflow-runtime/src/execution-contract.ts';
import { assert } from "../packages/workflow-runtime/src/validation.ts";
import {main as analyze} from './qrspi/helpers/development-analysis.ts';

/** Policy and acceptance remain local to this workflow. */
export async function run({request,definition}:{request:Request;definition:string}) {
  const {assignment,source,baseCommit}=request.inputs as any;

  object(source,['repository','commit','member']); pin(source);
  assert(/^[a-f0-9]{40}$/.test(baseCommit),'Exact ancestor comparison base required');
  assert(assignment.member===source.member && assignment.publishCandidate!==true && assignment.delivery===undefined,'Review-only source authority mismatch');
  process.env.DEVELOPMENT_REQUEST=JSON.stringify(assignment);
  process.env.ALLOW_SOURCE_EFFECTS='false';
  const result=await main({definition,reviewBase:baseCommit,candidate:source.commit,sourceRepository:source.repository,request:assignment});

  try { return {...result,...await analyze()}; }
  catch { return {...result,analysis:'failed'}; }
}
