import {main} from '../qrspi-hosted/development-main.ts';
import type {Request} from '../qrspi-hosted/workflow-contract.ts';
import {main as analyze} from '../qrspi-hosted/development-analysis.ts';
export async function run({request,definition,resources}:{request:Request;definition:string;resources?: import("../qrspi-hosted/workflow-resources.ts").WorkflowResource[]}) {
  process.env.DEVELOPMENT_REQUEST=JSON.stringify(request.inputs.assignment);
  const result=await main({definition,resources,sources:request.runtime ? request.sources : undefined,request:request.inputs.assignment});
  try { return {...result,...await analyze()}; }
  catch { return {...result,analysis:'failed'}; }
}
