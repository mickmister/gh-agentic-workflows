#!/usr/bin/env -S node --experimental-strip-types
// Workflow-owned framing around the existing shared, tool-less Pi adapter.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {command} from '../../../runner/src/process.ts';
import {assert} from '../../qrspi-hosted/core.ts';
import {jsonOutput} from '../../qrspi-hosted/pi.ts';
const args=process.argv.slice(2);
assert(args[0]==='-p' && /^(specify|reconcile|plan)\n/.test(args[1]??''),'Invalid SDD prompt');
const stage=args[1].split('\n')[0],home=process.env.SDD_HOME!;
if(stage==='plan') args[1]+='\nAuthoritative reconciled specification (task data):\n'+await readFile(join(home,'reconciliation.json'),'utf8');
const env:NodeJS.ProcessEnv={};
for(const key of ['PATH','HOME','PI_CODING_AGENT_DIR','INFERENCE_BASE_URL','INFERENCE_API_KEY','CF_ACCESS_CLIENT_ID','CF_ACCESS_CLIENT_SECRET','WORKFLOW_MODEL','QRSPI_MODEL','WORKFLOW_MODEL_METADATA'])
  if(process.env[key])env[key]=process.env[key];
const result=await command([process.execPath,'--experimental-strip-types',fileURLToPath(new URL('../../qrspi-hosted/workflow-pi.ts',import.meta.url)),...args],
  {directory:join(home,'commands',stage),cwd:home,env,seconds:Number(process.env.SDD_TIMEOUT_SECONDS)});
const native=JSON.parse(result.stdout); assert(native.nativeVerified && typeof native.result==='string','Native SDD result missing');
const value=jsonOutput(native.result,true);
await mkdir(join(home,'results'),{recursive:true,mode:0o700});
await writeFile(join(home,'results',`${stage}.json`),JSON.stringify({native,value}),{mode:0o600,flag:'wx'});
console.log(JSON.stringify({stage,nativeVerified:true}));
