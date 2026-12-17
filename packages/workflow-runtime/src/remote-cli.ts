// Thin projection over precisely the same invocation/services as contextual MCP.
import { readFile, lstat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { invokeContextual } from './remote-contextual.ts';
import { createRemoteS3Records } from './remote-records.ts';
export async function remoteCli(args: string[], env: NodeJS.ProcessEnv, cwd = process.cwd(), fetcher: typeof fetch = fetch, storeFactory = createRemoteS3Records) {
  const [operation, inputFile] = args;
  const tool = { inspect: 'workflow_status', evidence: 'workflow_evidence', validate: 'workflow_validate', run: 'workflow_run', list: 'workflow_list', describe: 'workflow_describe' }[operation];
  if (!tool || args.length !== 2) throw Error('Usage: remote-cli <inspect|evidence|validate|run|list|describe> <input.json>');
  const info = await lstat(inputFile);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 32000) throw Error('Bounded regular input JSON required');
  const input = JSON.parse(await readFile(inputFile, 'utf8'));
  return invokeContextual(JSON.parse(env.DEVFRAME_CONNECTION_JSON ?? 'null'), env, cwd, tool, input, fetcher, storeFactory);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(await remoteCli(process.argv.slice(2), process.env))); }
  catch (error) { console.error(error instanceof Error ? error.message : 'Remote invocation failed; inspect same execution, never replay uncertainty'); process.exitCode = 1; }
}
