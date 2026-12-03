import {mkdir, writeFile} from 'node:fs/promises';
import {dirname} from 'node:path';
import {assert} from './core.ts';
import {within} from './workspace.ts';
import {path} from './workflow-contract.ts';
export type WorkflowResource = {path:string; text:string};
/** Opaque pinned leaves are data for native execution, never imported modules. */
export async function materializeWorkflowResources(root:string, resources:WorkflowResource[]) {
  assert(resources.length<=32 && new Set(resources.map(r=>r.path)).size===resources.length,'Invalid resource closure');
  let total=0;
  for(const resource of resources) {
    path(resource.path);
    assert(!resource.path.split('/').some(p=>p.startsWith('.') && p!=='.github') && !/\.(?:ts|js|mjs|ya?ml)$/.test(resource.path), 'Unsupported resource leaf');
    assert(typeof resource.text==='string' && !resource.text.includes('\0') && Buffer.byteLength(resource.text)<=128000,'Invalid resource');
    total+=Buffer.byteLength(resource.text); assert(total<=2048000,'Resource closure too large');
  }
  for(const resource of resources) {
    const target=within(root,resource.path);
    await mkdir(dirname(target),{recursive:true,mode:0o700});
    await writeFile(within(root,resource.path),resource.text,{flag:'wx',mode:0o600});
  }
}
