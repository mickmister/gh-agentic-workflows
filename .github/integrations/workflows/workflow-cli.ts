import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { cli } from '../../../packages/workflow-runtime/src/operation-cli.ts';

export { cli } from '../../../packages/workflow-runtime/src/operation-cli.ts';
import { localHost } from '../../../packages/workflow-runtime/src/workflow-operation-local.ts';
import { assert } from "../../../packages/workflow-runtime/src/validation.ts";
import {actionsHost,githubAPI,type ActionsConfig} from './workflow-actions.ts';
import {Runs} from '../../../packages/workflow-runtime/src/run-observations.ts';
import {publishReviewPacket} from '../../../agent-workflows/qrspi/helpers/review-publication.ts';

export async function configuredHost(args: string[], signal?: AbortSignal) {
  const flags: Record<string,string> = {};

  for(let i=0;i<args.length;i+=2) {
    assert(['--state-dir','--config'].includes(args[i]) && !Object.hasOwn(flags,args[i]) && Boolean(args[i+1]),'Expected --state-dir ABSOLUTE [--config TRUSTED_FILE]');
    flags[args[i]]=args[i+1];
  }

  assert(flags['--state-dir'],'Explicit private state directory required');
  const config=flags['--config'] ? JSON.parse(await readFile(flags['--config'],'utf8')) : undefined;
  const api=config?.runtime==='github-actions'?githubAPI():undefined;
  const actorId=api ? (await api('/user')).id : undefined;
  const host=api ? actionsHost(new Runs(flags['--state-dir']),{...config,actorId} as ActionsConfig,api) : localHost(flags['--state-dir'],config?.checkout?config:undefined,signal);

  if(config?.review) host.publishReview=input=>publishReviewPacket(input,config.review,signal);

  return host;
}

export async function main(args: string[]) {
  const controller = new AbortController();
  const interrupt = (signal: NodeJS.Signals) => controller.abort(signal);
  const onInt = () => interrupt('SIGINT'), onTerm = () => interrupt('SIGTERM');

  process.on('SIGINT',onInt); process.on('SIGTERM',onTerm);

  try {
    const host = await configuredHost(args,controller.signal);

    // Decode incrementally so chunk boundaries cannot alter request identity or inputs.
    process.stdin.setEncoding('utf8');
    let input = '';

    for await (const chunk of process.stdin) { input += chunk; assert(Buffer.byteLength(input) <= 128000,'Input too large'); }

    const result = await cli(input,host);

    console.log(JSON.stringify(result));

    if(!result.ok) process.exitCode=1;
  } finally { process.removeListener('SIGINT',onInt); process.removeListener('SIGTERM',onTerm); }
}

if(process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).catch(()=>{
  console.log(JSON.stringify({schemaVersion:1,operationId:null,operation:null,methodologyAcceptance:null,ok:false,error:{code:'FAILED',message:'Invalid host configuration or input stream'}})); process.exitCode=1;
});
