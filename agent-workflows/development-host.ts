import {main} from './qrspi/helpers/development-main.ts';
import type {Request} from '../packages/workflow-runtime/src/execution-contract.ts';
import {main as analyze} from './qrspi/helpers/development-analysis.ts';

export async function run({request,definition}:{request:Request;definition:string}) {
  process.env.DEVELOPMENT_REQUEST=JSON.stringify(request.inputs.assignment);
  const result=await main({definition,request:request.inputs.assignment});

  try { return {...result,...await analyze()}; }
  catch { return {...result,analysis:'failed'}; }
}
