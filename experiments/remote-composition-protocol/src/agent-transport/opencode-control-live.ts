import { pathToFileURL } from 'node:url';
import { containedProbe } from './containment.js';

/** Parent-only admission; dependency output is discarded inside the supervisor. */
export async function opencodeControlLive(env: NodeJS.ProcessEnv, admitted: boolean) {
  if (!admitted) throw Error('Parent admission required');

  const isolated: Record<string, string> = {};

  for (const key of ['PATH', 'HOME', 'QUALIFICATION_IMAGE', 'INFERENCE_BASE_URL', 'INFERENCE_API_KEY', 'CF_ACCESS_CLIENT_ID', 'CF_ACCESS_CLIENT_SECRET']) {
    if (env[key]) isolated[key] = env[key]!;
  }

  return containedProbe(new URL('./opencode-control-worker.ts', import.meta.url), [], process.cwd(), isolated,
    event => console.log(JSON.stringify(event)), 90_000);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  opencodeControlLive(process.env, process.argv.length === 3 && process.argv[2] === '--parent-approved-live')
    .then(ok => { process.exitCode = ok ? 0 : 1; })
    .catch(() => { console.error('OpenCode active-control probe unqualified.'); process.exitCode = 1; });
}
