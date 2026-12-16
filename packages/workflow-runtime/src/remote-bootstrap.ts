import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, lstat } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { fileURLToPath } from 'node:url';
import { name } from '../../workflow-tools/src/contracts.ts';
import { remoteBinding } from '../../workflow-tools/src/remote-github.ts';
import { installationBinding, bindDiscoveredWorkspace, type WorkspaceManifest } from './remote-workspace.ts';
import { stageNugsConfig } from './remote-nugs-config.ts';
import { checkoutRemotePin } from './remote-checkout.ts';
import { sourcePnpmArgs } from './remote-source-check.ts';
import { accountConnection, accountStorage } from './remote-account-config.ts';
import { sameRemoteScope, stableJson } from '../../workflow-tools/src/remote-contract.ts';
import type { AgentTurnHost } from '../../workflow-tools/src/agent-invocation.ts';
import { createRemoteS3Records, remoteStorage, type RemoteS3Records } from './remote-records.ts';
import { claimRemoteRunner, receivingFacts, verifyRemoteStart } from './remote-receiver.ts';
import { RemoteNativeRecords, type runRemoteDevelopment } from './remote-native.ts';
import { retainRemoteEvidence } from './remote-retention.ts';
const exec = promisify(execFile);
const receiverConnection = z.strictObject({ binding: remoteBinding,
  storage: remoteStorage.omit({ accessKeyId: true, secretAccessKey: true, sessionToken: true }),
});
const installationConnection = z.strictObject({ binding: installationBinding,
  storage: remoteStorage.omit({ accessKeyId: true, secretAccessKey: true, sessionToken: true, workspace: true }),
  discovery: z.strictObject({ target: z.string().min(1).max(160), configFile: z.string().startsWith('/').optional() }),
});
export const remoteReceiverSettings = z.union([
  z.strictObject({ version: z.literal(3), connection: accountConnection }),
  z.strictObject({ version: z.literal(2), connection: installationConnection }),
  z.strictObject({ version: z.literal(1), connections: z.array(receiverConnection).min(1).max(64) }),
]);
/** Published pinned nugs CLI, authenticated via operator's installed target.
 * A hint only narrows bounded discovery; neither hint nor remote record grants scope. */
export async function discoverRemoteWorkspace(target: string, workspace: string, signal: AbortSignal, configFile?: string) {
  const cli = fileURLToPath(new URL('../../../node_modules/@mickmister/nugs/bin/nugs.js', import.meta.url));
  const result = await exec(process.execPath, [cli, 'workspace', 'discover', ...(target ? ['--target', target] : []), '--prefix', workspace, '--limit', '32', ...(configFile ? ['--config', configFile] : [])],
    { env: { PATH: process.env.PATH, HOME: process.env.HOME, DEVFRAME_AGENT_TOKEN: process.env.DEVFRAME_AGENT_TOKEN, NUGS_STORAGE_URL: process.env.NUGS_STORAGE_URL }, cwd: configFile ? dirname(configFile) : undefined, signal, timeout: 30000, maxBuffer: 256000 });
  const value = JSON.parse(result.stdout).discovery;
  if (!Array.isArray(value?.workspaces) || value.workspaces.length > 32 || value.next_token) throw Error('Workspace discovery is ambiguous/truncated');
  const matches = value.workspaces.filter((item: any) => (!target || item.target === target) && item.workspace === workspace && item.manifest?.workspace === workspace && !item.error
    && /^[a-f0-9]{40}$/.test(item.commit) && /^[a-f0-9]{40}$/.test(item.manifest_version));
  if (matches.length !== 1) throw Error('Workspace unavailable/ambiguous in authenticated discovery');
  return { ...matches[0].manifest, engagement: matches[0].engagement,
    manifestCommit: matches[0].commit, manifestVersion: matches[0].manifest_version } as WorkspaceManifest & { engagement?: string; manifestCommit?: string; manifestVersion?: string };
}
export type RemoteBootstrapEffects = {
  // Controlled adapter tests may replace network checkout/install/import only.
  // The production entry never accepts these through settings or tool JSON.
  store?: (config: unknown, signal: AbortSignal) => RemoteS3Records;
  discover?: typeof discoverRemoteWorkspace;
  checkout?(repository: string, commit: string, target: string): Promise<void>;
  prepareRuntime?(runtime: string): Promise<void>;
  loadRuntime?(runtime: string): Promise<{ runRemoteDevelopment: typeof runRemoteDevelopment }>;
};
export async function runRemoteBootstrap(settings: z.infer<typeof remoteReceiverSettings>, env: NodeJS.ProcessEnv, root: string,
  fetcher: typeof fetch = fetch, effects: RemoteBootstrapEffects = {}) {
  const required = (key: string) => { const value = env[key]; if (!value) throw Error(`Missing remote receiver setting: ${key}`); return value; };
  const facts = receivingFacts.parse({ repository: required('GITHUB_REPOSITORY'), ref: required('GITHUB_REF'), sha: required('GITHUB_SHA'),
    workflow: required('GITHUB_WORKFLOW_REF'), actor: required('GITHUB_ACTOR'), actorId: required('GITHUB_ACTOR_ID'), runId: required('GITHUB_RUN_ID'),
    attempt: Number(required('GITHUB_RUN_ATTEMPT')), event: required('GITHUB_EVENT_NAME') });
  const id = required('REMOTE_EXECUTION'), digest = required('REMOTE_SPECIFICATION_DIGEST');
  if (!/^[a-f0-9]{64}$/.test(id) || !/^[a-f0-9]{64}$/.test(digest)) throw Error('Invalid remote dispatch inputs');
  const token = settings.version === 3 ? (settings.connection.credential.kind === 'env' ? required(settings.connection.credential.name)
    : (() => { throw Error('Actions receiver requires selected environment account credential'); })()) : required('REMOTE_APP_USER_TOKEN');
  const signal = AbortSignal.timeout(21_000_000);
  // Bounded exact-ID reads under operator-approved namespaces. No bucket scan,
  // workspace selected by tool input, or mutable per-execution profile variable.
  let connections: z.infer<typeof receiverConnection>[];
  let revalidateContext = async () => {};
  let verifyWorkspaceRecord = async (_record: import('../../workflow-tools/src/remote-contract.ts').RemoteRecord) => {};
  if (settings.version === 3) {
    const workspace = name.parse(required('REMOTE_WORKSPACE')), connection = settings.connection;
    const engagement = required('REMOTE_ENGAGEMENT'), workspaceRef = required('REMOTE_WORKSPACE_REF');
    if (!connection.binding.members.includes(facts.actorId)) throw Error('Account actor scope denied');
    const discoveryConfig = await stageNugsConfig(env, root);
    const discovered = await (effects.discover ?? discoverRemoteWorkspace)('', workspace, signal, discoveryConfig);
    if (discovered.engagement !== engagement || !/^ws-[a-f0-9]{32}$/.test(workspaceRef)) throw Error('Account workspace engagement denied');
    const binding = bindDiscoveredWorkspace({ ...connection.binding, engagement, workspaceRef }, workspace, discovered);
    revalidateContext = async () => {
      const fresh = await (effects.discover ?? discoverRemoteWorkspace)('', workspace, signal, discoveryConfig);
      if (fresh.engagement !== engagement || fresh.manifestVersion !== discovered.manifestVersion || fresh.manifestCommit !== discovered.manifestCommit
        || stableJson(bindDiscoveredWorkspace({ ...connection.binding, engagement, workspaceRef }, workspace, fresh)) !== stableJson(binding)) throw Error('Authenticated workspace effect binding changed');
    };
    verifyWorkspaceRecord = async record => {
      // The hint locates exactly one candidate namespace; it never authorizes it.
      // Validate retained scope/digest, then require authenticated manifest facts
      // and current source grants before provider verification or claim effects.
      if (!sameRemoteScope(record, binding) || record.specification.intent.workspace !== workspace) throw Error('Admitted workspace identity mismatch');
      const witness = record.specification.workspaceBinding;
      if (witness && (witness.workspaceRef !== record.workspaceRef || witness.engagement !== record.engagement
        || witness.manifestVersion !== discovered.manifestVersion || witness.manifestCommit !== discovered.manifestCommit)) throw Error('Admitted workspace manifest witness mismatch');
      for (const source of record.specification.execution?.sources ?? []) {
        if (!binding.sources.some(grant => grant.member === source.member && grant.repository === source.repository && grant.branch === source.branch)) throw Error('Admitted workspace source identity mismatch');
      }
    };
    connections = [{ binding, storage: { ...accountStorage(connection, env), workspace, actor: `github:${facts.actorId}`, accountScope: binding.accountScope, engagement, workspaceRef } }];
  } else if (settings.version === 2) {
    const workspace = name.parse(required('REMOTE_WORKSPACE')), connection = settings.connection;
    if (connection.storage.actor !== `github:${facts.actorId}` || !sameRemoteScope(connection.storage, connection.binding)
      || !connection.binding.members.includes(facts.actorId)) throw Error('Installation actor scope denied');
    const discoveryConfig = await stageNugsConfig({ ...env, ...(!env.REMOTE_NUGS_CONFIG_JSON && !env.REMOTE_NUGS_CONFIG_FILE && connection.discovery.configFile
      ? { REMOTE_NUGS_CONFIG_FILE: connection.discovery.configFile } : {}) }, root);
    if (discoveryConfig && !discoveryConfig.startsWith('/')) throw Error('Private absolute nugs config file required');
    const discovered = await (effects.discover ?? discoverRemoteWorkspace)(connection.discovery.target, workspace, signal, discoveryConfig);
    connections = [{ binding: bindDiscoveredWorkspace(connection.binding, workspace, discovered), storage: { ...connection.storage, workspace } }];
  } else connections = settings.connections;
  const candidates = connections.filter(connection => connection.storage.actor === `github:${facts.actorId}`
    && connection.binding.deployment.repository === facts.repository && connection.binding.deployment.workflow === facts.workflow.slice(facts.repository.length + 1).split('@')[0]);
  let selected: { connection: z.infer<typeof receiverConnection>; store: ReturnType<typeof createRemoteS3Records> } | undefined;
  try {
    for (const connection of candidates) {
      if (connection.storage.workspace !== connection.binding.workspace || !sameRemoteScope(connection.storage, connection.binding))
        throw Error('Receiver storage/installation scope mismatch');
      const candidate = (effects.store ?? createRemoteS3Records)({ ...connection.storage, accessKeyId: required(settings.version === 3 ? 'AWS_ACCESS_KEY_ID' : 'REMOTE_S3_ACCESS_KEY_ID'), secretAccessKey: required(settings.version === 3 ? 'AWS_SECRET_ACCESS_KEY' : 'REMOTE_S3_SECRET_ACCESS_KEY'),
        ...((settings.version === 3 ? env.AWS_SESSION_TOKEN : env.REMOTE_S3_SESSION_TOKEN) ? { sessionToken: settings.version === 3 ? env.AWS_SESSION_TOKEN : env.REMOTE_S3_SESSION_TOKEN } : {}) }, signal);
      try {
        if (await candidate.read(id)) {
          if (selected) throw Error('Ambiguous remote namespace mapping');
          selected = { connection, store: candidate };
        } else candidate.destroy();
      } catch (error) { candidate.destroy(); throw error; }
    }
    if (!selected) throw Error('Remote execution unavailable in approved namespaces');
    const { store, connection } = selected;
    const runner = await claimRemoteRunner(store, id, digest, facts, async record => { await verifyWorkspaceRecord(record); await revalidateContext(); return verifyRemoteStart(record, facts, connection.binding, token, signal, fetcher); });
    return await runner.start(async () => {
      try {
        await mkdir(root, { recursive: true, mode: 0o700 });
        const spec = runner.record.specification;
        if (!spec.execution) throw Error('Admitted execution settings required');
        // Network credentials exist only for trusted Git checkout/publication;
        // native shell/check env is separately reduced by remote-native.
        const networkEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: root, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}` };
        const checkout = async (repository: string, commit: string, target: string, base?: string) => {
          await runner.active();
          if (effects.checkout) return effects.checkout(repository, commit, target);
          await checkoutRemotePin(repository, commit, target, networkEnv, base);
        };
        const runtime = join(root, 'runtime'), source = join(root, 'source'), home = join(root, 'invocation');
        await checkout(spec.runtime.repository, spec.runtime.commit, runtime);
        const marker = await lstat(join(runtime, spec.runtime.path)); if (!marker.isFile() || marker.isSymbolicLink()) throw Error('Runtime pin must name a regular manifest');
        const cleanEnv = { PATH: process.env.PATH, HOME: root, LANG: 'C.UTF-8' };
        if (effects.prepareRuntime) await effects.prepareRuntime(runtime);
        else {
          await exec('pnpm', [...sourcePnpmArgs, 'install', '--frozen-lockfile', '--ignore-scripts'], { cwd: runtime, env: cleanEnv, timeout: 180000, maxBuffer: 1000000 });
          await exec('uv', ['sync', '--project', 'toolchains/spec-kit', '--frozen', '--python', '3.12.16', '--no-dev'], { cwd: runtime, env: cleanEnv, timeout: 180000, maxBuffer: 1000000 });
        }
        const members = [];
        for (const selected of spec.resolved.sources) {
          const setting = spec.execution.sources.find(item => item.member === selected.repo && item.repository === selected.repository);
          if (!setting) throw Error('Missing admitted member settings');
          const directory = join(source, selected.repo);
          await checkout(selected.repository, selected.commit, directory, selected.base ?? selected.commit);
          members.push({ ...setting, base: selected.base ?? selected.commit, checkoutTip: selected.commit, directory, remote: `https://github.com/${selected.repository}.git` });
        }
        const resources = new Map<string, { pin: typeof spec.definition; text: string }>();
        for (const pin of spec.resources) {
          await runner.active();
          const response = await fetcher(`https://api.github.com/repos/${pin.repository}/contents/${pin.path.split('/').map(encodeURIComponent).join('/')}?ref=${pin.commit}`, {
            redirect: 'error', signal, headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' } });
          if (!response.ok) throw Error('Pinned deployment resource unavailable');
          const body = await response.text(); if (body.length > 400000) throw Error('Resource exceeds bound');
          const value = JSON.parse(body);
          if (value.type !== 'file' || value.encoding !== 'base64' || value.size > 256000 || typeof value.content !== 'string') throw Error('Invalid pinned deployment resource');
          const bytes = Buffer.from(value.content, 'base64'); if (bytes.byteLength !== value.size) throw Error('Resource size mismatch');
          resources.set(pin.path, { pin, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) });
        }
        const graph = resources.get(spec.definition.path);
        if (!graph || stableJson(graph.pin) !== stableJson(spec.definition)) throw Error('Definition not in exact admitted resource closure');
        const resource: AgentTurnHost['resource'] = async (_parent, ref) => {
          const value = resources.get(ref); if (!value) throw Error('Resource outside admitted remote closure'); return value;
        };
        await runner.active();
        // Execute the independently pinned runtime, not the receiving checkout.
        const module = effects.loadRuntime ? await effects.loadRuntime(runtime)
          : await import(pathToFileURL(join(runtime, 'packages/workflow-runtime/src/remote-native.ts')).href) as { runRemoteDevelopment: typeof runRemoteDevelopment };
        const result = await module.runRemoteDevelopment({ record: runner.record, claim: runner.claim,
          records: new RemoteNativeRecords(store, id, () => runner.active()), runtime, source, home, members,
          remote: members[0]?.remote ?? '', signal: AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, runner.claim.deadline - Date.now()))]),
          graph: graph.text, resource, active: () => runner.active(), networkEnv });
        const evidence = await retainRemoteEvidence(store, id, runner.claim, home);
        return await runner.retain('completed', { ...result, evidence });
      } catch {
        let evidence: Awaited<ReturnType<typeof retainRemoteEvidence>> | undefined;
        try { evidence = await retainRemoteEvidence(store, id, runner.claim, join(root, 'invocation')); } catch { /* Report incomplete retention explicitly. */ }
        await runner.retain('failed', { nativeCompletion: false, retention: evidence ? 'retained-partial-execution' : 'unavailable-or-incomplete',
          ...(evidence ? { evidence } : {}), failure: 'Remote bootstrap/native execution failed; inspect private retained evidence' });
        throw Error('Remote execution failed; native completion not established');
      }
    });
  } finally { selected?.store.destroy(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const raw = process.env.REMOTE_RECEIVER_JSON;
    if (!raw || Buffer.byteLength(raw) > 64000) throw Error('REMOTE_RECEIVER_JSON minimal installation/storage settings required');
    // Operator settings contain no execution/profile singleton. Dispatch inputs
    // supply only ID/digest; every native setting comes from the admitted record.
    const settings = remoteReceiverSettings.parse(JSON.parse(raw));
    await runRemoteBootstrap(settings, process.env, join(process.env.RUNNER_TEMP ?? '/tmp', `remote-${process.env.REMOTE_EXECUTION}`));
  } catch (error) { console.error(error instanceof Error ? error.message : 'Remote receiver failed'); process.exitCode = 1; }
}
