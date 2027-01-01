// Native resource selection, not a role language. All paths name exact Git blobs.
import { basename, dirname, join } from 'node:path';
import { assert } from "./validation.ts";
import { object, path, digest } from './execution-contract.ts';
import { deploymentSkills, deploymentSkillsPath } from './worker-skill-config.ts';

export const repositorySkillResource = (name: string) => /(?:^|\/)\.(?:pi|agents)\/skills\//.test(name);
export type NativeAuthority = { tools: string[]; mcpDigests: string[]; writePaths?: string[] };

export function nativeConfiguration(step: any, files: {path:string;content:string}[], authority?: NativeAuthority) {
  assert(authority && Array.isArray(authority.tools) && Array.isArray(authority.mcpDigests), 'Native Pi requires operator tool and MCP authority');
  // Pi reads project sessionDir even before trust. Do not materialize executable
  // project settings; native resources are selected explicitly from agentDir.
  assert(files.every(f=>f.path.split('/').every((part,i,parts)=>part!=='.pi' || parts[i+1]==='skills' && i+2<parts.length)),  'Project .pi resources require a separate trust boundary');
  const deployment = files.find(f=>f.path===deploymentSkillsPath);

  if(deployment) deploymentSkills.parse(JSON.parse(deployment.content));

  assert(step.cwd === '.' || typeof step.cwd === 'string', 'Invalid native cwd');

  if(step.cwd !== '.') path(step.cwd);

  assert(step.cwd === '.' || files.some(f=>f.path.startsWith(step.cwd+'/')), 'Native cwd must exist in pinned resources');
  path(step.config);

  const get = (name:string) => { path(name); const file=files.find(f=>f.path===name);

    assert(file, 'Native resource not declared');

    return file.content; };

  const settings=JSON.parse(get(step.config));

  object(settings,['skills','defaultTools']);
  assert(Array.isArray(settings.skills) && settings.skills.length <= 16, 'Invalid native skills');
  const skills=settings.skills.map((s:unknown)=>{ path(s); const name=join(dirname(step.config),s);

    get(name); assert(basename(name) === 'SKILL.md', 'Select explicit SKILL.md files');

    return name; });

  assert(Array.isArray(settings.defaultTools) && settings.defaultTools.every((t:unknown)=> typeof t==='string' && /^(read|native_edit|codemode|tool_search|mcp__[A-Za-z0-9_]+__[A-Za-z0-9_]+)$/.test(t) && authority.tools.includes(t)), 'Tool exceeds native operator ceiling');
  const writable = step.writable ?? [];

  assert(Array.isArray(writable) && writable.length <= 16, 'Invalid writable source selection');

  for(const name of writable) {
    path(name); get(name);
    assert(authority.writePaths?.includes(name) && settings.defaultTools.includes('native_edit'), 'Source edit exceeds operator ceiling');
    assert(name !== step.config && name !== step.mcp && !skills.includes(name), 'Cannot edit native configuration');
    // Skill inputs and configuration are reviewed resources, never edit targets.
    assert(name !== deploymentSkillsPath && !repositorySkillResource(name) && !skills.some((skill:string)=>dirname(skill)==='.' || name.startsWith(dirname(skill)+'/')),
      'Cannot edit native skill resources');

    if(deployment) {
      const config=deploymentSkills.parse(JSON.parse(deployment.content));
      const entries=[...config.global.include,...Object.values(config.sets).flat(),...Object.values(config.global.override),...Object.values(config.roles).flatMap(s=>[...s.include,...Object.values(s.override)])];

      assert(!entries.some(entry=>dirname(entry)==='.' || name.startsWith(dirname(entry)+'/')), 'Cannot edit deployment skill resources');
    }
  }

  assert(!settings.defaultTools.includes('native_edit') || writable.length > 0, 'Edit tool requires explicit source paths');
  let mcp:any = {mcpServers:{}};

  if(step.mcp) {
    mcp=JSON.parse(get(step.mcp)); object(mcp,['mcpServers']);
    assert(authority.mcpDigests.includes(digest(mcp)), 'MCP configuration not authorized by operator digest');
    assert(mcp.mcpServers && typeof mcp.mcpServers==='object' && !Array.isArray(mcp.mcpServers), 'Invalid MCP servers');

    for(const [name,server] of Object.entries(mcp.mcpServers) as [string,any][]) {
      assert(/^[A-Za-z0-9_]+$/.test(name), 'Invalid MCP server name');
      object(server,['url','exposure','toolExposure','headers','description'],['url']);
      assert(typeof server.url==='string' && /^https?:\/\//.test(server.url), 'Only operator-authorized HTTP MCP supported');
      assert(!JSON.stringify(server).includes('!'), 'MCP command interpolation is forbidden');
      // No server credentials are inherited from the host. Environment references
      // are native Pi syntax, but only explicitly supplied session vars can resolve.
    }
  }

  const deploymentConfig=deployment ? deploymentSkills.parse(JSON.parse(deployment.content)) : null;
  const entries=[...skills,...(deploymentConfig ? [...deploymentConfig.global.include,...Object.values(deploymentConfig.sets).flat(),...Object.values(deploymentConfig.global.override),...Object.values(deploymentConfig.roles).flatMap(s=>[...s.include,...Object.values(s.override)])] : [])];
  const immutableSkills=files.filter(f=>f.path===deploymentSkillsPath || repositorySkillResource(f.path) || entries.some((entry:string)=>dirname(entry)==='.' || f.path.startsWith(dirname(entry)+'/'))).map(f=>f.path);

  return {immutableSkills,writable,cwd:step.cwd,config:step.config,mcpPath:step.mcp ?? null,skills,tools:settings.defaultTools as string[],mcp,
    resources:files.map(f=>({path:f.path,digest:digest(f.content)}))};
}
