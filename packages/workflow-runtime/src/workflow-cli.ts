import { readFile, writeFile } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assert } from "./validation.ts";
import { validateRequest } from './execution-contract.ts';
import { prepare, executePrepared, type Binding } from './spec-kit-executor.ts';
import { Runs, type Provider } from './run-observations.ts';

export const help = `workflow (milestone 1, repository-local Node 22.19+ entry)
  node --experimental-strip-types packages/workflow-runtime/src/workflow-cli.ts validate --request FILE --config FILE --json
  node --experimental-strip-types packages/workflow-runtime/src/workflow-cli.ts run --request FILE --config FILE --runtime local --state-dir ABSOLUTE --wait --json
  node --experimental-strip-types packages/workflow-runtime/src/workflow-cli.ts status|inspect RUN_ID --state-dir ABSOLUTE --json
Configuration: trusted JSON {repository,checkout,workspace:{handle,ref},capabilities}.
No default workspace or state directory. Run records/evidence are private local files.
This bounded Spec Kit fixture slice runs synchronously (--wait required).
Adapters: node-test (execute-tests), pi-text (tool-less), pi-native (explicit native skills/MCP; operator ceiling required).
Graph-authored text roles and bounded fanout supported; no role/graph-ID allowlist.
Docker, github-actions, task chooser, remote status/cancel/wait, shell/edit-enabled Pi roles,
additional source members and nixRecipeId resolution are NOT implemented and reject.
validate reads exact local Git objects and graph resources; no builds/models/writes.
A completed engine is NOT methodology approval. Do not put secrets in requests.
See docs/workflow-cli-milestone.md for configuration, examples and evidence limits.`;

export async function main(args: string[]) {
  if(!args.length || args[0] === '--help') { console.log(help);

    return; }

  const [command,...rest] = args, flags: { [key:string]: string|boolean } = {}, positional: string[] = [];

  for(let i=0;i<rest.length;i++) {
    const key=rest[i];

    if(!key.startsWith('--')) { positional.push(key); continue; }

    assert(['--request','--config','--runtime','--state-dir','--wait','--json'].includes(key) && !(key in flags),'Unknown or duplicate flag');

    if(['--wait','--json'].includes(key)) flags[key]=true;
    else { assert(Boolean(rest[i+1]) && !rest[i+1].startsWith('--'),'Missing flag value'); flags[key]=rest[++i]; }
  }

  const emit=(value: unknown) => console.log(JSON.stringify(value));

  assert(['validate','run','status','inspect'].includes(command),'Unsupported command; see --help');
  const allowed = command === 'validate' ? ['--request','--config','--json'] : command === 'run' ? ['--request','--config','--runtime','--state-dir','--wait','--json'] : ['--state-dir','--json'];

  assert(Object.keys(flags).every(f=>allowed.includes(f)), 'Flag not supported for command');

  if(command === 'status' || command === 'inspect') {
    assert(positional.length === 1 && typeof flags['--state-dir'] === 'string','Run ID and state directory required');
    const r=await new Runs(flags['--state-dir']).read(positional[0]);

    // A lost foreground launcher cannot be presumed alive or failed.
    if(['dispatching','queued','running'].includes(r.state)) r.state='uncertain';

    emit(r);

    return;
  }

  assert(positional.length === 0 && typeof flags['--request'] === 'string' && typeof flags['--config'] === 'string','Request and trusted configuration required');

  if(command === 'run') assert(flags['--runtime'] === 'local' && flags['--wait'] === true,'Only synchronous --runtime local --wait is implemented');

  const request=validateRequest(JSON.parse(await readFile(flags['--request'],'utf8')));
  const binding=JSON.parse(await readFile(flags['--config'],'utf8')) as Binding;

  assert(isAbsolute(binding.checkout),'Trusted checkout must be absolute');
  const prepared=await prepare(request,binding);

  if(command === 'validate') { emit({schemaVersion:1,valid:true,workflow:request.workflow,definitionDigest:prepared.definitionDigest,engine:prepared.engine});

    return; }

  assert(typeof flags['--state-dir'] === 'string','Explicit private state directory required');
  const runs=new Runs(flags['--state-dir']);
  const interruption = new AbortController();
  const interrupt = (signal: NodeJS.Signals) => interruption.abort(signal);
  const onInt = () => interrupt('SIGINT'), onTerm = () => interrupt('SIGTERM');

  process.on('SIGINT',onInt); process.on('SIGTERM',onTerm);
  const provider: Provider = {runtime:'local',async launch(record) {
    const result=await executePrepared(prepared,join(runs.location(record.runId),'execution'),interruption.signal);

    await writeFile(join(runs.location(record.runId),'result.json'),JSON.stringify(result),{mode:0o600});

      return {id:record.runId};
  },async status(record) {
    const result=JSON.parse(await readFile(join(runs.location(record.runId),'result.json'),'utf8'));

    return {state:result.state,provider:{id:record.runId,status:result.engineStatus,conclusion:result.state},evidence:result};
  },async cancel() { throw new Error('Local cancellation API unsupported'); }};

  try {
  let record=await runs.launch(request,provider);

  if(record.state === 'queued') record=await runs.refresh(record.runId,provider);

  emit(record);

    if(record.state !== 'completed') process.exitCode=1;
  } finally { process.removeListener('SIGINT',onInt); process.removeListener('SIGTERM',onTerm); }
}

if(process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).catch((error: unknown) => {
  const message = error instanceof Error && !('cmd' in error) ? error.message : 'Pinned source or configuration could not be read';

  console.log(JSON.stringify({schemaVersion:1,error:{code:'INVALID_OR_UNSUPPORTED',message}})); process.exitCode=1;
});
