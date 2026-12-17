// Trusted Actions-only account entry. Transport context is never authority.
import { mkdir, writeFile, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import { accountConnection, accountStorage } from './remote-account-config.ts';
import { discoverRemoteWorkspace, remoteReceiverSettings, runRemoteBootstrap } from './remote-bootstrap.ts';
import { bindDiscoveredWorkspace } from './remote-workspace.ts';
import { createRemoteS3Records } from './remote-records.ts';
import { githubRemoteHost } from '../../workflow-tools/src/remote-github.ts';
import { remoteServices } from '../../workflow-tools/src/remote-services.ts';
import { remoteExecutionId, remoteSpecification, stableJson } from '../../workflow-tools/src/remote-contract.ts';
import { intent } from '../../workflow-tools/src/contracts.ts';
import { invoke } from '../../workflow-tools/src/definitions.ts';
export const launchEnvelope = z.strictObject({ version: z.literal(1), workspace: intent.shape.workspace,
  key: intent.shape.key, witness: remoteSpecification.shape.workspaceBinding.unwrap(), task: z.string().min(1).max(12000) });
const actor = 'github:369155458';
export async function admitActions(connectionRaw: unknown, launchRaw: unknown, env: NodeJS.ProcessEnv, configFile: string,
  fetcher: typeof fetch = fetch, storeFactory = createRemoteS3Records, inspect = false) {
  const connection = accountConnection.parse(connectionRaw), launch = launchEnvelope.parse(launchRaw);
  if (connection.credential.kind !== 'env' || connection.credential.name !== 'DEVFRAME_AGENT_TOKEN' || !env.DEVFRAME_AGENT_TOKEN
    || !connection.binding.members.includes('369155458')) throw Error('Selected Actions PAT account required');
  const signal = AbortSignal.timeout(180000);
  // Fixed labels only: no URLs, payloads, identifiers, errors or credentials.
  const timed = async <T>(phase: string, action: () => Promise<T>): Promise<T> => {
    const start = performance.now(); let ok = false;
    try { const value = await action(); ok = true; return value; }
    finally { console.error(JSON.stringify({ admissionPhase: phase, durationMs: Math.round(performance.now() - start), ok })); }
  };
  const binding = async () => {
    const discovered = await timed('authenticated-discovery', () => discoverRemoteWorkspace('', launch.workspace, signal, configFile));
    if (discovered.engagement !== launch.witness.engagement || discovered.manifestVersion !== launch.witness.manifestVersion
      || discovered.manifestCommit !== launch.witness.manifestCommit) throw Error('Launch witness differs from authenticated discovery');
    return bindDiscoveredWorkspace({ ...connection.binding, engagement: launch.witness.engagement, workspaceRef: launch.witness.workspaceRef }, launch.workspace, discovered);
  };
  const selected = await binding();
  const store = storeFactory({ ...accountStorage(connection, env), workspace: launch.workspace, actor,
    accountScope: selected.accountScope, engagement: selected.engagement, workspaceRef: selected.workspaceRef }, signal);
  try {
    const host = githubRemoteHost({ binding, async token() { return env.DEVFRAME_AGENT_TOKEN!; },
      async workspaceBinding() { await binding(); return launch.witness; }, async thread() { return undefined; } }, fetcher);
    const resolve = host.resolve.bind(host), dispatch = host.dispatch.bind(host);
    host.resolve = (...args) => timed('github-resolve', () => resolve(...args));
    host.dispatch = (...args) => timed('dispatch', () => dispatch(...args));
    const authorize = host.authorize.bind(host);
    host.authorize = async (spec, principal) => {
      if (stableJson(spec.workspaceBinding ?? null) !== stableJson(launch.witness)) throw Error('Retained occurrence witness mismatch');
      await timed('github-authorize', () => authorize(spec, principal));
    };
    const read = store.read.bind(store), replace = store.replace.bind(store);
    store.read = (...args) => timed('s3-readback', () => read(...args));
    store.replace = (...args) => timed('s3-persistence', () => replace(...args));
    const services = remoteServices(store, host).services;
    const input = { workspace: launch.workspace, key: launch.key, workflow: 'development', input: { task: launch.task, repos: ['github-ultimate'] } };
    const id = await remoteExecutionId({ ...selected, actor }, launch.key);
    try {
      await invoke({ actor, callId: `actions-${env.GITHUB_RUN_ID ?? 'controlled'}`, signal, async authorize() {}, services }, inspect ? 'workflow_status' : 'workflow_run', inspect ? { id } : input);
    } catch {
      // Never reinterpret transport failure as permission for another dispatch.
      // The exact retained record is the reconciliation reference.
      const prior = await store.read(id);
      if (prior) throw Error(`Admission outcome uncertain; reconcile execution ${id}, phase ${prior.value.phase}; reuse the same launch key`);
      throw Error(`Admission failed before retained readback; reconcile exact execution ${id}; reuse the same launch key`);
    }
    const record = (await store.read(id))!.value;
    if (!record.specification.workspaceBinding || record.specification.workspaceBinding.workspaceRef !== launch.witness.workspaceRef || record.specification.workspaceBinding.engagement !== launch.witness.engagement || record.specification.workspaceBinding.manifestVersion !== launch.witness.manifestVersion || record.specification.workspaceBinding.manifestCommit !== launch.witness.manifestCommit) throw Error('Retained occurrence witness mismatch');
    return { id, specDigest: record.specDigest, phase: record.phase, state: record.receipt.state, provider: record.receipt.provider ?? null };
  } finally { store.destroy(); }
}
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
    let input = ''; for await (const chunk of process.stdin) { input += chunk; if (input.length > 8000) throw Error('Credential query exceeds bound'); }
    const query = Object.fromEntries(input.trim().split('\n').map(line => line.split(/=(.*)/s).slice(0, 2)));
    const url = new URL(process.env.NUGS_STORAGE_URL!);
    if (process.argv[3] === 'get' && query.protocol === 'https' && query.host === 'github.com' && query.path === url.pathname.slice(1) && process.env.DEVFRAME_AGENT_TOKEN)
      process.stdout.write(`username=x-access-token\npassword=${process.env.DEVFRAME_AGENT_TOKEN}\n\n`);
  } else try {
    const settings = remoteReceiverSettings.parse(JSON.parse(process.env.REMOTE_RECEIVER_JSON ?? ''));
    if (settings.version !== 3) throw Error('Account receiver v3 required');
    const launch = process.argv[2] === 'admit' ? launchEnvelope.parse(JSON.parse(process.env.REMOTE_LAUNCH_JSON ?? '')) : undefined;
    const root = join(process.env.RUNNER_TEMP ?? '/tmp', `remote-actions-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`);
    const config = await stageActionsHome(process.env, root, launch?.witness.engagement ?? process.env.REMOTE_ENGAGEMENT!);
    process.env.HOME = root; process.env.REMOTE_NUGS_CONFIG_FILE = config;
    if (launch) {
      if (!['admit', 'inspect'].includes(process.env.REMOTE_LAUNCH_OPERATION ?? 'admit')) throw Error('Invalid launch operation');
      const result = await admitActions(settings.connection, launch, process.env, config, fetch, createRemoteS3Records, process.env.REMOTE_LAUNCH_OPERATION === 'inspect');
      if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `execution=${result.id}\nspecification_digest=${result.specDigest}\n`);
      if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `Execution: \`${result.id}\`; specification: \`${result.specDigest}\`; phase: ${result.phase}; state: ${result.state}; provider: ${JSON.stringify(result.provider)}. Reuse the same logical launch key; do not create another generation after uncertainty.\n`);
    } else await runRemoteBootstrap(settings, process.env, join(root, 'execution'));
  } catch (error) { console.error(error instanceof Error ? error.message : 'Account Actions entry failed'); process.exitCode = 1; }
}
