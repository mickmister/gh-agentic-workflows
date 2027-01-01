import { readFile, writeFile } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { assert } from "./validation.ts";
import { prepare, executePrepared, type Binding } from './spec-kit-executor.ts';
import { Runs, type Provider } from './run-observations.ts';
import type { Host } from './workflow-operation.ts';

export function localHost(stateDirectory: string, binding?: Binding, signal?: AbortSignal): Host {
  const runs = new Runs(stateDirectory);

  if(!binding) return {runs};

  assert(isAbsolute(binding.checkout),'Trusted checkout must be absolute');
  const provider: Provider = {
    runtime:'local',
    async launch(record) {
      const prepared = await prepare(record.request,binding);
      const result = await executePrepared(prepared,join(runs.location(record.runId),'execution'),signal);

      await writeFile(join(runs.location(record.runId),'result.json'),JSON.stringify(result),{mode:0o600,flag:'wx'});

      return {id:record.runId};
    },
    async status(record) {
      try {
        const result = JSON.parse(await readFile(join(runs.location(record.runId),'result.json'),'utf8'));

        return {state:result.state,provider:{id:record.runId,status:result.engineStatus,conclusion:result.state},evidence:result};
      } catch(error: any) {
        if(error.code !== 'ENOENT') throw error;

        // A foreground launcher cannot be presumed alive. Never redispatch.
        return {state:'uncertain',provider:record.provider};
      }
    },
    async cancel() { throw Error('Local cancellation API unsupported'); }
  };

  return {runs,execution:{provider,cancel:false,capabilities:binding.capabilities.filter(c=>c !== 'pi-native' || binding.native !== undefined),async validate(request) {
    const prepared = await prepare(request,binding);

    return {valid:true,workflow:request.workflow,definitionDigest:prepared.definitionDigest,engine:prepared.engine};
  }}};
}
