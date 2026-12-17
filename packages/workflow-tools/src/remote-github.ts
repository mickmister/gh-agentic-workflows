// Credential-owning extension/stdio adapter. No server, local runtime or fallback.
import { z } from 'zod';
import { remoteScopeFields, remoteScopeIdentity, validRemoteScope } from './remote-layout.ts';
import { validateManagedGraph } from './managed-graph.ts';
import { commit, descriptor, developmentInput, jsonObject, name, path, pin, repository } from './contracts.ts';
import { remoteExecutionSettings, remoteDigest, stableJson, type RemoteSpecification, type RemoteThread } from './remote-contract.ts';
import type { Invocation } from './definitions.ts';
import type { RemoteHost, RemotePrincipal } from './remote-services.ts';

const ref = z.string().min(1).max(200).refine(value => !/[\s~^:?*[\\]/.test(value) && !value.includes('..') && !value.includes('@{'));
export const remoteBinding = z.strictObject({
  workspace: name, appId: z.number().int().positive().optional(), ...remoteScopeFields,
  members: z.array(z.string().regex(/^\d+$/)).min(1),
  deployment: z.strictObject({ repository, branch: ref, workflow: path, catalog: path }),
  runtime: pin,
  sources: z.array(z.strictObject({ member: name, repository, branch: ref })).min(1).max(64),
  // Standing grant, set by trusted connection settings, never a descriptor.
  workflows: z.array(name).min(1), execution: remoteExecutionSettings.optional(),
});
export type RemoteBinding = z.infer<typeof remoteBinding>;
export const managedRemoteCatalog = z.strictObject({ version: z.literal(1), workflows: z.array(z.strictObject({
  // Paths resolve against the exact catalog commit (no self-referential SHA).
  descriptor: descriptor.omit({ definition: true }), definition: path, resources: z.array(path).max(128),
  execution: z.strictObject({ adapter: z.enum(['git-development', 'native-read']), capabilities: z.array(z.enum(['agent-invoke', 'source-git-read', 'source-git-write', 'source-git-publish'])).max(4) }).optional(),
})).max(64) });
export interface GitHubRemoteConnections {
  /** Origin mapping/stdio context selects exactly one account or App connection.
   * Resolves workspace using nugs; no workspace registration table is required. */
  binding(context: Invocation): Promise<RemoteBinding>;
  token(context: Invocation): Promise<string>;
  /** Captured authenticated attachment maps aliases only for a NEW intent. */
  resolveBinding?(context: Invocation, input: import('./contracts.ts').Intent): Promise<RemoteBinding>;
  workspaceBinding?(context: Invocation): Promise<RemoteSpecification['workspaceBinding']>;
  thread(context: Invocation): Promise<RemoteThread | undefined>;
}
/** Real GitHub REST adapter. Fetch injection is for controlled adapter tests,
 * never a configurable API origin. Requests cannot select credentials or hosts. */
export function githubRemoteHost(connections: GitHubRemoteConnections, fetcher: typeof fetch = fetch): RemoteHost {
  // Each composition is scoped to one canonical invocation. Never share this
  // verified context across users or calls; create a new host from contextFactory.
  let session: { binding: RemoteBinding; principal: RemotePrincipal; context: Invocation; token: string; login?: string } | undefined;
  async function api(route: string, method = 'GET', body?: unknown) {
    if (!session) throw Error('Unverified remote connection');
    const response = await fetcher('https://api.github.com' + route, { method, redirect: 'error', credentials: 'omit', cache: 'no-store',
      signal: AbortSignal.any([session.context.signal, AbortSignal.timeout(15000)]),
      headers: { authorization: `Bearer ${session.token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!response.ok) throw Error(`Remote GitHub ${method} failed (${response.status}); reconcile uncertain effects`);
    if (response.status === 204) return null;
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > 2_000_000) throw Error('GitHub response exceeds bound');
    return JSON.parse(text);
  }
  const branchRoute = (repo: string, branch: string) => `/repos/${repo}/git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`;
  async function head(repo: string, branch: string): Promise<string> {
    const value = await api(branchRoute(repo, branch));
    return commit.parse(value.object?.sha);
  }
  async function file(selected: z.infer<typeof pin>) {
    const value = await api(`/repos/${selected.repository}/contents/${selected.path.split('/').map(encodeURIComponent).join('/')}?ref=${selected.commit}`);
    if (value.type !== 'file' || value.encoding !== 'base64' || typeof value.content !== 'string' || value.size > 256000 || value.content.length > 350000)
      throw Error('Expected bounded managed resource');
    const bytes = Uint8Array.from(atob(value.content.replaceAll('\n', '')), char => char.charCodeAt(0));
    if (bytes.byteLength > 256000 || value.size !== bytes.byteLength) throw Error('Resource size mismatch');
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  }
  async function catalogAt(sha: string, p: RemotePrincipal) {
    const binding = checked(p);
    const catalog = managedRemoteCatalog.parse(JSON.parse(await file({ repository: binding.deployment.repository, commit: sha, path: binding.deployment.catalog })));
    if (new Set(catalog.workflows.map(item => item.descriptor.id)).size !== catalog.workflows.length) throw Error('Duplicate managed workflow');
    return catalog.workflows.filter(item => binding.workflows.includes(item.descriptor.id)).map(item => ({ ...item,
      descriptor: descriptor.parse({ ...item.descriptor, definition: { repository: binding.deployment.repository, commit: sha, path: item.definition } }),
    }));
  }
  function checked(p: RemotePrincipal) {
    if (!session || stableJson(session.principal) !== stableJson(p)) throw Error('Remote principal mismatch');
    return session.binding;
  }
  return {
    async principal(context) {
      if (session) throw Error('GitHub remote host is per invocation; do not reuse authenticated context');
      const binding = remoteBinding.parse(await connections.binding(context)), token = await connections.token(context);
      if (!token || !validRemoteScope(binding) || (binding.installationId !== undefined && !binding.appId)) throw Error('Explicit account or App authorization required');
      // Set transport context only, before deriving a verified principal.
      session = { binding, context, token, principal: { actor: '', workspace: binding.workspace, ...remoteScopeIdentity(binding) } };
      try {
        const user = await api('/user');
        if (!Number.isSafeInteger(user.id) || !binding.members.includes(String(user.id)) || typeof user.login !== 'string'
          || context.actor !== `github:${user.id}`) throw Error('Workspace user denied');
        // Legacy App installation discovery retains its historical complete
        // repository grant check; account PAT/OAuth checks selected effects.
        const required = new Set(binding.installationId === undefined ? [binding.deployment.repository]
          : [binding.deployment.repository, binding.runtime.repository, ...binding.sources.map(source => source.repository)]);
        if (binding.installationId !== undefined) {
        // Exact installation lookup avoids silently trusting a partial first page.
        const installs = await api('/user/installations?per_page=100');
        const installation = installs.installations?.find((item: { id: number }) => item.id === binding.installationId);
        if (installation?.app_id !== binding.appId || installation.permissions?.actions !== 'write') throw Error('Standing Actions grant denied');
        // User-token-compatible installation repository discovery. Bound pages;
        // failure or a truncated search denies, never widens the grant.
        const granted = new Set<string>();
        for (let page = 1; page <= 10; page++) {
          const result = await api(`/user/installations/${binding.installationId}/repositories?per_page=100&page=${page}`);
          if (!Array.isArray(result.repositories)) throw Error('Invalid installation repository page');
          for (const repo of result.repositories) granted.add(String(repo.full_name));
          if ([...required].every(repo => granted.has(repo)) || result.repositories.length < 100) break;
        }
        for (const repo of required) {
          if (!granted.has(repo)) throw Error('Installation repository denied');
        }
        }
        for (const repo of required) {
          if (binding.installationId === undefined) {
            const repository = await api(`/repos/${repo}`);
            if (repository.full_name !== repo || repository.archived || repository.disabled || repository.permissions?.push !== true) throw Error('Current repository effects denied');
          }
          const permission = await api(`/repos/${repo}/collaborators/${encodeURIComponent(user.login)}/permission`);
          if (!['write', 'maintain', 'admin'].includes(permission.permission)) throw Error('Repository role denied');
        }
        session.login = user.login;
        session.principal = { actor: `github:${user.id}`, workspace: binding.workspace, ...remoteScopeIdentity(binding) };
        return session.principal;
      } catch (error) { session = undefined; throw error; }
    },
    thread: context => connections.thread(context),
    async catalog(p) {
      const binding = checked(p);
      return (await catalogAt(await head(binding.deployment.repository, binding.deployment.branch), p)).map(item => item.descriptor);
    },
    async resolve(input, p) {
      const standing = checked(p), binding = connections.resolveBinding ? remoteBinding.parse(await connections.resolveBinding(session!.context, input)) : standing;
      if (!validRemoteScope(binding) || stableJson(remoteScopeIdentity(binding)) !== stableJson(remoteScopeIdentity(standing)) || binding.workspace !== standing.workspace) throw Error('Resolved workspace scope mismatch');
      const deploymentSha = await head(binding.deployment.repository, binding.deployment.branch);
      const selected = (await catalogAt(deploymentSha, p)).find(item => item.descriptor.id === input.workflow);
      if (!selected) throw Error('Managed workflow denied');
      const adapter = selected.execution?.adapter ?? (input.workflow === 'development' ? 'git-development' : undefined);
      if (!adapter) throw Error('Managed graph execution contract required');
      if (adapter === 'native-read' && (selected.descriptor.effects !== 'read' || selected.execution?.capabilities.some(cap => cap !== 'agent-invoke')))
        throw Error('Read graph capability ceiling denied');
      const authored = adapter === 'git-development' ? developmentInput.parse(input.input) : { repos: [] as string[] };
      if (adapter === 'native-read') validateManagedGraph(await file(selected.descriptor.definition), input.workflow, adapter, [selected.definition, ...selected.resources]);
      if (adapter === 'native-read' && (selected.descriptor.interfaceEncoding !== 'spec-kit-native'
        || Object.keys(input.input).some(key => !Object.hasOwn(selected.descriptor.inputSchema, key)))) throw Error('Managed native input interface denied');
      const sources = [];
      for (const member of authored.repos) {
        const source = binding.sources.find(item => item.member === member);
        if (!source) throw Error('Source member denied');
        const sha = await head(source.repository, source.branch);
        sources.push({ repo: source.member, repository: source.repository, commit: sha, base: sha });
      }
      const resources = [...new Set([selected.descriptor.definition.path, ...selected.resources])].map(resource => ({ repository: binding.deployment.repository, commit: deploymentSha, path: resource }));
      // Verify complete declared closure exists before admission, including actual
      // workflow YAML. Native Spec Kit still owns execution/interface semantics.
      for (const resource of resources) await file(resource);
      const workspaceBinding = await connections.workspaceBinding?.(session!.context);
      return { version: 1, intent: input, ...(workspaceBinding ? { workspaceBinding } : {}), ...(binding.execution ? { execution: { ...binding.execution, adapter,
        sources: binding.execution.sources.filter(source => authored.repos.includes(source.member)) } } : {}),
        deployment: { repository: binding.deployment.repository, ref: `refs/heads/${binding.deployment.branch}`, commit: deploymentSha, workflow: binding.deployment.workflow },
        runtime: binding.runtime, definition: selected.descriptor.definition, resources,
        resolved: { intent: input, runtime: binding.runtime, definition: selected.descriptor.definition, sources,
          policies: { standaloneResult: 'receipt', onboardingStorage: 'configured-store', workflowPublication: 'explicit' } } };
    },
    async authorize(spec: RemoteSpecification, p) {
      const binding = checked(p);
      if (spec.intent.workspace !== p.workspace || spec.deployment.repository !== binding.deployment.repository
        || spec.deployment.ref !== `refs/heads/${binding.deployment.branch}` || spec.deployment.workflow !== binding.deployment.workflow
        || !binding.workflows.includes(spec.intent.workflow) || spec.runtime.repository !== binding.runtime.repository
        || spec.runtime.path !== binding.runtime.path || spec.resolved.sources.some(source => !binding.sources.some(item => item.repository === source.repository)))
        throw Error('Current deployment/runtime/source grants denied');
      if (spec.execution && (!binding.execution || spec.execution.sources.some(source => !binding.execution!.sources.some(grant =>
        stableJson({ ...source, member: grant.member }) === stableJson(grant)) || !binding.sources.some(grant => grant.repository === source.repository && grant.branch === source.branch)))) throw Error('Current native source effect grants denied');
      // Check only the selected effects, not the mutable whole-workspace roster.
      for (const repo of new Set([spec.runtime.repository, ...spec.resolved.sources.map(source => source.repository)])) {
        if (binding.installationId === undefined) {
          const actual = await api(`/repos/${repo}`);
          if (actual.full_name !== repo || actual.archived || actual.disabled || actual.permissions?.push !== true) throw Error(`Current repository effects denied: ${repo}`);
        }
        const permission = await api(`/repos/${repo}/collaborators/${encodeURIComponent(session!.login!)}/permission`);
        if (!['write', 'maintain', 'admin'].includes(permission.permission)) throw Error(`Repository role denied: ${repo}`);
      }
      // Historical SHA may differ from current defaults; verify its original
      // catalog and complete exact closure, not today's replacement descriptor.
      const selected = (await catalogAt(spec.deployment.commit, p)).find(item => item.descriptor.id === spec.intent.workflow);
      const resources = selected && [...new Set([selected.descriptor.definition.path, ...selected.resources])].map(resource => ({ repository: binding.deployment.repository, commit: spec.deployment.commit, path: resource }));
      if (spec.execution?.adapter === 'native-read') {
        if (selected?.descriptor.effects !== 'read' || selected.execution?.capabilities.some(cap => cap !== 'agent-invoke')) throw Error('Read graph capability ceiling denied');
        validateManagedGraph(await file(spec.definition), spec.intent.workflow, 'native-read', spec.resources.map(pin => pin.path));
      }
      if (spec.execution?.adapter && spec.execution.adapter !== (selected?.execution?.adapter ?? (spec.intent.workflow === 'development' ? 'git-development' : undefined))) throw Error('Managed adapter contract changed');
      if (!selected || stableJson(selected.descriptor.definition) !== stableJson(spec.definition) || stableJson(resources) !== stableJson(spec.resources))
        throw Error('Exact historical definition/resource closure denied');
      const runtimeCommit = await api(`/repos/${spec.runtime.repository}/git/commits/${spec.runtime.commit}`);
      if (runtimeCommit.sha !== spec.runtime.commit) throw Error('Runtime commit mismatch');
      for (const source of spec.resolved.sources) {
        const actual = await api(`/repos/${source.repository}/git/commits/${source.commit}`);
        if (actual.sha !== source.commit) throw Error('Source commit mismatch');
      }
    },
    async dispatch(record, p) {
      const binding = checked(p), spec = record.specification;
      if (await remoteDigest(spec) !== record.specDigest || await head(spec.deployment.repository, binding.deployment.branch) !== spec.deployment.commit)
        throw Error('Receiving deployment moved; attempted retained without replay');
      await api(`/repos/${spec.deployment.repository}/actions/workflows/${encodeURIComponent(spec.deployment.workflow.split('/').at(-1)!)}/dispatches`, 'POST', {
        ref: binding.deployment.branch, inputs: { execution: record.id, specification_digest: record.specDigest, workspace: spec.intent.workspace, ...(p.accountScope ? { engagement: p.engagement, workspace_ref: p.workspaceRef } : {}) },
      });
    },
    async evidence(record, p): Promise<z.infer<typeof jsonObject>> {
      checked(p);
      const provider = record.receipt.provider;
      if (!provider) return { dispatch: record.phase, provider: 'unacknowledged', nativeCompletion: false };
      if (provider.repository !== record.specification.deployment.repository) throw Error('Provider repository mismatch');
      const run = await api(`/repos/${provider.repository}/actions/runs/${encodeURIComponent(provider.runId)}/attempts/${provider.attempt}`);
      const spec = record.specification;
      if (String(run.id) !== provider.runId || run.run_attempt !== provider.attempt || run.repository?.full_name !== provider.repository
        || run.head_sha !== spec.deployment.commit || `refs/heads/${run.head_branch}` !== spec.deployment.ref
        || `github:${run.actor?.id}` !== record.actor || run.path !== spec.deployment.workflow || run.event !== 'workflow_dispatch')
        throw Error('Provider evidence correlation mismatch');
      return { repository: provider.repository, runId: provider.runId, attempt: provider.attempt,
        status: String(run.status), conclusion: run.conclusion === null ? null : String(run.conclusion), nativeCompletion: false };
    },
  };
}
