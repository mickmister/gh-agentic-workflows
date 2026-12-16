import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { name } from '../../workflow-tools/src/contracts.ts';
import { stableJson } from '../../workflow-tools/src/remote-contract.ts';
import type { WorkspaceManifest } from './remote-workspace.ts';
const exec = promisify(execFile);
const contextSchema = z.object({ workspace: name, workspace_ref: z.string().regex(/^ws-[a-f0-9]{32}$/), engagement: z.string().min(1).max(200) });
export async function publishedWorkspaceContext(cwd: string, env: NodeJS.ProcessEnv = process.env) {
  const directory = await realpath(cwd);
  const cli = fileURLToPath(new URL('../../../node_modules/@mickmister/nugs/bin/nugs.js', import.meta.url));
  const run = async (args: string[]) => {
    try { return JSON.parse((await exec(process.execPath, [cli, ...args], { cwd: directory,
      env: { PATH: env.PATH, HOME: env.HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME, XDG_CACHE_HOME: env.XDG_CACHE_HOME }, timeout: 30000, maxBuffer: 256000 })).stdout); }
    catch { throw Error('Published nugs directory context/manifest unavailable; explicit attachment required (no automatic repair)'); }
  };
  const raw = await run(['workspace', 'context']);
  const context = contextSchema.parse(raw.context ?? raw);
  const document = await run(['documents', 'read', '--name', 'workspace/manifest.json', '--workspace-ref', context.workspace_ref]);
  if (document.workspace !== context.workspace || document.workspace_ref !== context.workspace_ref || document.engagement !== context.engagement
    || !/^[a-f0-9]{40}$/.test(document.document?.version) || !/^[a-f0-9]{40}$/.test(document.document?.commit)) throw Error('Attached manifest identity mismatch');
  const manifest = JSON.parse(document.document.text) as WorkspaceManifest;
  if (manifest.workspace !== context.workspace) throw Error('Attached manifest workspace mismatch');
  return { directory, context, manifest, manifestVersion: document.document.version as string, manifestCommit: document.document.commit as string };
}
export async function contextualWorkspace(cwd: string, env: NodeJS.ProcessEnv = process.env) {
  const initial = await publishedWorkspaceContext(cwd, env);
  return { ...initial, async current() {
    const current = await publishedWorkspaceContext(initial.directory, env);
    if (stableJson(current.context) !== stableJson(initial.context) || current.directory !== initial.directory) throw Error('MCP directory attachment changed; reconnect explicitly');
    return current;
  } };
}
