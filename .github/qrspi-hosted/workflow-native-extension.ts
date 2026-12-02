// Trusted enforcement extension. Never load graph-owned executable extensions.
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { readFile, realpath, appendFile, writeFile } from 'node:fs/promises';
import { resolve, join, sep } from 'node:path';
export default async function(pi:ExtensionAPI) {
  const policy=JSON.parse(await readFile(process.env.WORKFLOW_NATIVE_POLICY!,'utf8'));
  const allowed=new Set<string>(policy.tools);
  const audit=join(process.env.PI_CODING_AGENT_DIR!,'native-resources.json');
  pi.on('before_agent_start', async(event)=>{
    await writeFile(audit,JSON.stringify({source:policy.source,resources:policy.resources,cwd:policy.cwd,
      skills:event.systemPromptOptions.skills,contextFiles:event.systemPromptOptions.contextFiles,
      tools:pi.getAllTools().map(t=>({name:t.name,exposure:t.exposure,authorized:allowed.has(t.name)})),
      activeTools:pi.getActiveTools()}),{mode:0o600});
  });
  pi.on('tool_call',async(event,ctx)=>{
    if(!allowed.has(event.toolName)) return {block:true,reason:'Outside operator tool ceiling'};
    if(event.toolName==='read') {
      const target=await realpath(resolve(ctx.cwd,String(event.input.path)));
      const root=await realpath(policy.snapshot);
      if(!target.startsWith(root+sep)) return {block:true,reason:'Read outside pinned snapshot'};
    }
  });
  pi.on('before_provider_request',async()=>{
    await writeFile(join(process.env.PI_CODING_AGENT_DIR!,'effective-tools.json'),JSON.stringify(pi.getAllTools().map(t=>({name:t.name,exposure:t.exposure,authorized:allowed.has(t.name)}))),{mode:0o600});
  });
  pi.on('tool_execution_end',async(event)=>{
    await appendFile(join(process.env.PI_CODING_AGENT_DIR!,'tool-audit.jsonl'),JSON.stringify({tool:event.toolName,parent:event.parentToolCallId,error:event.isError})+'\n',{mode:0o600});
  });
}
