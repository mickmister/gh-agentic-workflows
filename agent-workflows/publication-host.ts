import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {Request} from '../packages/workflow-runtime/src/execution-contract.ts';
import { publicationCommand, publicationScope } from '../packages/workflow-runtime/src/publication-command.ts';

/** A command-only native Spec Kit graph. No agent or source-delivery capability. */
export async function run({request,definition}:{request:Request;definition:string}) {
  const root=join(process.env.WORKFLOW_HOME!,'publication');

  await mkdir(root,{recursive:true,mode:0o700});
  const yaml=join(root,'workflow.yml'),packet=join(root,'packet.json'),output=join(root,'result.json');

  await writeFile(yaml,definition,{mode:0o600});await writeFile(packet,JSON.stringify(request.inputs.packet),{mode:0o600});
  await publicationScope({deadline:Date.now()+Math.min(request.policy.timeoutSeconds,180)*1000},async(signal,deadline)=>publicationCommand(
    fileURLToPath(new URL('../toolchains/spec-kit/.venv/bin/specify',import.meta.url)),['workflow','run',yaml,'--json'],root,signal,deadline,undefined,
    {PUBLICATION_OWNED_GROUP:'true',REVIEW_PUBLICATION_STEP:fileURLToPath(new URL('./publication-step.ts',import.meta.url)),REVIEW_PUBLICATION_PACKET:packet,REVIEW_PUBLICATION_OUTPUT:output}));
  const result=JSON.parse(await readFile(output,'utf8'));

  return {status:'completed',reportUrl:result.link,publication:result};
}
