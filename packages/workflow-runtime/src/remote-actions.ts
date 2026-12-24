// Trusted Actions-only account entry. Transport context is never authority.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { remoteReceiverSettings, runRemoteBootstrap } from './remote-bootstrap.ts';

export async function stageActionsHome(env: NodeJS.ProcessEnv, root: string, engagement: string) {
  const url = new URL(env.NUGS_STORAGE_URL ?? '');

  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.username || url.password || url.search || url.hash || !/^\/[\w.-]+\/[\w.-]+(?:\.git)?$/.test(url.pathname)) throw Error('Credential-free GitHub nugs storage URL required');

  await mkdir(root, { recursive: true, mode: 0o700 });
  const helper = `!"${process.execPath}" --experimental-strip-types "${fileURLToPath(import.meta.url)}" credential`;

  await writeFile(join(root, '.gitconfig'), `[credential]\n\tuseHttpPath = true\n\thelper = ${helper}\n`, { mode: 0o600, flag: 'wx' });
  const config = join(root, 'nugs.json');

  await writeFile(config, JSON.stringify({ workspace_stores: { actions: { remote: url.href, engagement } } }), { mode: 0o600, flag: 'wx' });

  return config;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === 'credential') {
    let input = '';

    for await (const chunk of process.stdin) { input += chunk;

      if (input.length > 8000) throw Error('Credential query exceeds bound'); }

    const query = Object.fromEntries(input.trim().split('\n').map(line => line.split(/=(.*)/s).slice(0, 2)));
    const url = new URL(process.env.NUGS_STORAGE_URL!);

    if (process.argv[3] === 'get' && query.protocol === 'https' && query.host === 'github.com' && query.path === url.pathname.slice(1) && process.env.DEVFRAME_AGENT_TOKEN)
      process.stdout.write(`username=x-access-token\npassword=${process.env.DEVFRAME_AGENT_TOKEN}\n\n`);
  } else try {
    const settings = remoteReceiverSettings.parse(JSON.parse(process.env.REMOTE_RECEIVER_JSON ?? ''));

    if (settings.version !== 3) throw Error('Account receiver v3 required');

    if (process.argv[2] !== 'receive') throw Error('Use remote-cli for local admission/inspection');

    const root = join(process.env.RUNNER_TEMP ?? '/tmp', `remote-actions-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`);
    const config = await stageActionsHome(process.env, root, process.env.REMOTE_ENGAGEMENT!);

    process.env.HOME = root; process.env.REMOTE_NUGS_CONFIG_FILE = config;
    await runRemoteBootstrap(settings, process.env, join(root, 'execution'));
  } catch (error) { console.error(error instanceof Error ? error.message : 'Account Actions entry failed'); process.exitCode = 1; }
}
