// Trusted enforcement extension. Never load graph-owned executable extensions.
import { defineTool, type ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { readFile, realpath, appendFile, writeFile } from 'node:fs/promises';
import { Type } from 'typebox';
import { resolve, join, sep } from 'node:path';

export default async function(pi:ExtensionAPI) {
  const policy=JSON.parse(await readFile(process.env.WORKFLOW_NATIVE_POLICY!,'utf8'));
  const allowed=new Set<string>(policy.tools);

  if(allowed.has('native_edit')) pi.registerTool(defineTool({
    name:'native_edit',label:'Edit isolated source',description:'Replace an explicitly authorized source file in this run. No Git or delivery effects.',
    parameters:Type.Object({path:Type.String(),content:Type.String({maxLength:64000})}),
    async execute(_id,args) {
      if(!policy.writable.includes(args.path)) throw Error('Source edit outside operator paths');

      const root=await realpath(policy.editRoot), target=await realpath(resolve(root,args.path));

      if(!target.startsWith(root+sep)) throw Error('Source edit escaped run');

      await writeFile(target,args.content,{mode:0o600});
      await writeFile(join(policy.snapshot,args.path),args.content,{mode:0o600});

      return {content:[{type:'text',text:'Isolated source updated'}],details:{path:args.path}};
    }
  }));

  const audit=join(process.env.PI_CODING_AGENT_DIR!,'native-resources.json');

  pi.on('before_agent_start', async(event)=>{
    await writeFile(audit,JSON.stringify({source:policy.source,resources:policy.resources,cwd:policy.cwd,
      skillManifest:policy.skillManifest,skills:event.systemPromptOptions.skills,contextFiles:event.systemPromptOptions.contextFiles,
      tools:pi.getAllTools().map(t=>({name:t.name,exposure:t.exposure,authorized:allowed.has(t.name)})),
      activeTools:pi.getActiveTools()}),{mode:0o600});
  });
  pi.on('tool_call',async(event,ctx)=>{
    if(!allowed.has(event.toolName)) return {block:true,reason:'Outside operator tool ceiling'};

    if(event.toolName==='read') {
      const target=await realpath(resolve(ctx.cwd,String(event.input.path)));
      const root=await realpath(policy.snapshot);

      if(!target.startsWith(root+sep)) {
        // Only exact effective retained files, not their parent session directory.
        let retained=false;

        for(const skill of policy.skillManifest?.skills ?? []) {
          for(const file of skill.identities) {
            if(target===await realpath(resolve(skill.path,'..',file.path))) retained=true;
          }
        }

        if(!retained) return {block:true,reason:'Read outside pinned snapshot and effective retained skills'};
      }
    }
  });
  pi.on('before_provider_request',async()=>{
    await writeFile(join(process.env.PI_CODING_AGENT_DIR!,'effective-tools.json'),JSON.stringify(pi.getAllTools().map(t=>({name:t.name,exposure:t.exposure,authorized:allowed.has(t.name)}))),{mode:0o600});
  });
  pi.on('tool_execution_end',async(event)=>{
    await appendFile(join(process.env.PI_CODING_AGENT_DIR!,'tool-audit.jsonl'),JSON.stringify({tool:event.toolName,parent:event.parentToolCallId,error:event.isError})+'\n',{mode:0o600});
  });
}
