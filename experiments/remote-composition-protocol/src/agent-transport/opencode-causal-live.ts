import { pathToFileURL } from 'node:url';
import { containedProbe } from './containment.js';

/** Parent only; no credential bytes in argv and no inherited ambient environment. */
export async function opencodeCausalLive(env: NodeJS.ProcessEnv, admitted: boolean) {
  if (!admitted) throw Error('Parent admission required');

  const isolated: Record<string, string> = {};

  for (const key of ['PATH', 'HOME', 'QUALIFICATION_IMAGE', 'INFERENCE_BASE_URL', 'INFERENCE_API_KEY', 'CF_ACCESS_CLIENT_ID', 'CF_ACCESS_CLIENT_SECRET']) {
    if (env[key]) isolated[key] = env[key]!;
  }

  return containedProbe(new URL('./opencode-causal-worker.ts', import.meta.url), [], process.cwd(), isolated,
    event => console.log(JSON.stringify(event)), 90_000);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  opencodeCausalLive(process.env, process.argv.length === 3 && process.argv[2] === '--parent-approved-live')
    .then(ok => { process.exitCode = ok ? 0 : 1; })
    .catch(() => { console.error('OpenCode causal measurement unavailable.'); process.exitCode = 1; });
}
