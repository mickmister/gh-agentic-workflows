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
const resources:Record<string,string>=JSON.parse(await readFile(join(home,'prompt-inputs.json'),'utf8'));
let prompt=args[1].slice(stage.length+1).replace(/@sdd-(context|instructions|specify_instructions|clarify_instructions|plan_instructions)\b/g,
  (marker,key)=>{assert(typeof resources[key]==='string','Missing prompt resource');return resources[key];});
if(stage==='plan') prompt+='\nAuthoritative reconciled specification (task data):\n'+await readFile(join(home,'reconciliation.json'),'utf8');
const promptFile=join(home,`${stage}-prompt.txt`);await writeFile(promptFile,prompt,{mode:0o600,flag:'wx'});
args[1]=stage+'\nRead the trusted prompt file.';
const env:NodeJS.ProcessEnv={};
env.WORKFLOW_RESULT_MAX_BYTES='32768';
env.WORKFLOW_PROMPT_FILE=promptFile;
for(const key of ['PATH','HOME','PI_CODING_AGENT_DIR','INFERENCE_BASE_URL','INFERENCE_API_KEY','CF_ACCESS_CLIENT_ID','CF_ACCESS_CLIENT_SECRET','WORKFLOW_MODEL','QRSPI_MODEL','WORKFLOW_MODEL_METADATA'])
  if(process.env[key])env[key]=process.env[key];
env.HOME=home;env.PI_CODING_AGENT_DIR=join(home,'pi');
const result=await command([process.execPath,'--experimental-strip-types',fileURLToPath(new URL('../../qrspi-hosted/workflow-pi.ts',import.meta.url)),...args],
  {directory:join(home,'commands',stage),cwd:home,env,seconds:Number(process.env.SDD_TIMEOUT_SECONDS)});
const native=JSON.parse(result.stdout); assert(native.nativeVerified && typeof native.result==='string','Native SDD result missing');
const value=jsonOutput(native.result,true);
await mkdir(join(home,'results'),{recursive:true,mode:0o700});
await writeFile(join(home,'results',`${stage}.json`),JSON.stringify({native,value}),{mode:0o600,flag:'wx'});
console.log(JSON.stringify({stage,nativeVerified:true}));
