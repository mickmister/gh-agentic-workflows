// Parent-only authoring: private typed drafts and retained no-replay publication.
import { z } from 'zod';
import { commit, descriptor, name, path } from './contracts.ts';
import { remoteDigest, stableJson } from './remote-json.ts';
import type { RemoteBinding } from './remote-github.ts';
import { validateManagedGraph } from './managed-graph.ts';
import type { RemotePrincipal } from './remote-services.ts';

export const authoringPolicy = z.strictObject({ member: name, root: path, policy: z.literal('explicit') });
export type NativeBundle = { definition: string; files: { path: string; text: string }[] };
export type NativeValidator = (bundle: NativeBundle, signal: AbortSignal) => Promise<void>;
export const authoringDraft = z.strictObject({ version: z.literal(1), owner: z.string().regex(/^[a-f0-9]{64}$/), base: commit,
  workflow: name, files: z.array(z.strictObject({ path, text: z.string() })).min(1), catalog: z.string(), registration: z.boolean() });
export const authoringEffect = z.strictObject({ version: z.literal(1), owner: z.string().regex(/^[a-f0-9]{64}$/), draft: z.string().regex(/^[a-f0-9]{64}$/), base: commit, candidate: commit });
export type AuthoringDraft = z.infer<typeof authoringDraft>;
export type AuthoringEffect = z.infer<typeof authoringEffect>;
/** Scope-bound, private S3 in production. Conditional create must be atomic, no retries. */
export interface AuthoringStore {
  readDraft(id: string): Promise<AuthoringDraft | null>;
  createDraft(id: string, value: AuthoringDraft): Promise<boolean>;
  readEffect(id: string): Promise<AuthoringEffect | null>;
  createEffect(id: string, value: AuthoringEffect): Promise<boolean>;
}
type Api = (route: string, method?: string, body?: unknown) => Promise<any>;
type FileRead = (pin: { repository: string; commit: string; path: string }) => Promise<string>;

export function githubAuthoring(api: Api, file: FileRead, head: (repo: string, branch: string) => Promise<string>,
  binding: RemoteBinding, principal: RemotePrincipal, signal: AbortSignal, native?: NativeValidator, storage?: AuthoringStore) {
  const repo = binding.deployment.repository, route = `/repos/${repo}/git`;

  function policy(member?: unknown) {
    const value = binding.authoring;

    if (!value || member !== undefined && member !== value.member || !value.root.startsWith('agent-workflows/')
      || value.root.split('/').some(part => part.startsWith('.'))) throw Error('Selected authoring repository policy required');

    return value;
  }

  function store() { if (!storage) throw Error('Private authoring storage required');

    return storage; }

  function safe(paths: string[]) {
    const p = policy();

    if (new Set(paths).size !== paths.length || paths.some(value => !path.safeParse(value).success || !value.startsWith(p.root + '/')
      || value.split('/').some(part => part.startsWith('.')) || value === binding.deployment.catalog
      || paths.some(other => other !== value && other.startsWith(value + '/')))) throw Error('Authoring path outside isolated package');
  }

  async function catalog(text: string) {
    const { managedRemoteCatalog } = await import('./remote-github.ts');
    const value = managedRemoteCatalog.parse(JSON.parse(text));

    if (new Set(value.workflows.map(item => item.descriptor.id)).size !== value.workflows.length) throw Error('Duplicate workflow identity');

    const all = value.workflows.flatMap(item => [item.definition, ...item.resources]);

    if (new Set(all).size !== all.length || all.some(item => item === binding.deployment.catalog || all.some(other => other.startsWith(item + '/')))) throw Error('Catalog resource ownership conflict');

    return value;
  }

  const catalogText = (sha: string) => file({ repository: repo, commit: sha, path: binding.deployment.catalog });

  type Entry = Awaited<ReturnType<typeof catalog>>['workflows'][number];

  function ceiling(entry: Entry) {
    if (entry.descriptor.interfaceEncoding !== 'spec-kit-native' || entry.execution?.adapter !== 'native-read'
      || entry.descriptor.effects !== 'read' || entry.execution.capabilities.some(cap => cap !== 'agent-invoke')
      || entry.descriptor.capabilities.length !== 0) throw Error('Authoring native capability ceiling denied');
  }

  async function owner() { return remoteDigest({ principal, deployment: binding.deployment, policy: policy() }); }

  async function load(branch: string, sha: string) {
    const identity = await owner(), prefix = `workflow-drafts/${identity}/`, id = branch.slice(prefix.length);

    if (!branch.startsWith(prefix) || !/^[a-f0-9]{64}$/.test(id) || sha !== id.slice(0, 40)) throw Error('Draft identity denied');

    const raw = await store().readDraft(id);

    if (!raw) throw Error('Private draft unavailable');

    const draft = authoringDraft.parse(raw);

    if (draft.owner !== identity || await remoteDigest(draft) !== id) throw Error('Draft integrity mismatch');

    safe(draft.files.map(item => item.path));
    const cat = await catalog(draft.catalog), previous = await catalog(await catalogText(draft.base));
    const entry = cat.workflows.find(item => item.descriptor.id === draft.workflow);

    if (!entry || stableJson([entry.definition, ...entry.resources]) !== stableJson(draft.files.map(item => item.path))) throw Error('Invalid resource closure');

    ceiling(entry);

    if (draft.registration) {
      if (previous.workflows.some(item => item.descriptor.id === draft.workflow)
        || stableJson(cat) !== stableJson({ ...previous, workflows: [...previous.workflows, entry] })) throw Error('Catalog registration incoherent');
    } else if (stableJson(cat) !== stableJson(previous) || !binding.workflows.includes(draft.workflow)) throw Error('Catalog changed outside registration');

    return { draft, entry, id };
  }

  async function validate(branch: string, sha: string) {
    const bundle = await load(branch, sha), { draft, entry } = bundle;

    if (!native) throw Error('Pinned Spec Kit draft validator is not configured');

    const graph = validateManagedGraph(draft.files[0].text, entry.descriptor.id, 'native-read', draft.files.map(item => item.path));

    if (Object.keys(graph).some(key => !['schema_version', 'workflow', 'inputs', 'outputs', 'steps'].includes(key))) throw Error('Graph extension outside authoring ceiling');

    if (stableJson(graph.inputs ?? {}) !== stableJson(entry.descriptor.inputSchema)
      || stableJson(graph.outputs ?? {}) !== stableJson(entry.descriptor.outputSchema)) throw Error('Catalog/native interface mismatch');

    for (const step of graph.steps) {
      const resource = draft.files.find(item => item.path === step.input.tool_policy_ref);

      if (!resource) throw Error('Missing native policy');

      z.strictObject({ role: z.literal('reader'), allowed: z.array(z.never()).max(0) }).parse(JSON.parse(resource.text));
    }

    signal.throwIfAborted();
    await native({ definition: entry.definition, files: draft.files }, signal);

    return bundle;
  }

  return {
    async read(workflow: string) {
      if (!binding.workflows.includes(workflow)) throw Error('Workflow read denied');

      const sha = await head(repo, binding.deployment.branch), cat = await catalog(await catalogText(sha));
      const entry = cat.workflows.find(item => item.descriptor.id === workflow);

      if (!entry) throw Error('Managed definition unavailable');

      const files = [];

      for (const path of [entry.definition, ...entry.resources]) files.push({ path, text: await file({ repository: repo, commit: sha, path }), version: sha });

      return { definition: descriptor.parse({ ...entry.descriptor, definition: { repository: repo, commit: sha, path: entry.definition } }), files };
    },
    async write(raw: Record<string, unknown>) {
      const p = policy(raw.repo);

      store(); signal.throwIfAborted();
      const files = z.array(z.strictObject({ path, expected: commit.nullable(), text: z.string() })).min(1).parse(raw.files);

      safe(files.map(item => item.path));

      if (files.some(item => item.text.includes('\0'))) throw Error('Invalid bundle text');

      const base = await head(repo, binding.deployment.branch), text = await catalogText(base), cat = await catalog(text);
      const { managedRemoteCatalog } = await import('./remote-github.ts');
      const registration = raw.registration === undefined ? undefined : managedRemoteCatalog.shape.workflows.element.parse(raw.registration);
      const candidates = cat.workflows.filter(item => stableJson([item.definition, ...item.resources]) === stableJson(files.map(item => item.path)));
      const selected = registration ?? (candidates.length === 1 ? candidates[0] : undefined);

      if (!selected || stableJson([selected.definition, ...selected.resources]) !== stableJson(files.map(item => item.path))) throw Error('Supply exactly one complete registered resource closure in catalog order');

      ceiling(selected);

      if (registration) {
        if (cat.workflows.some(item => item.descriptor.id === selected.descriptor.id
          || [item.definition, ...item.resources].some(value => files.some(file => file.path === value || file.path.startsWith(value + '/') || value.startsWith(file.path + '/'))))) throw Error('Catalog registration conflict');

        if (files.some(item => item.expected !== null)) throw Error('Registration is create-only');
      } else if (!binding.workflows.includes(selected.descriptor.id)) throw Error('Workflow edit denied');

      for (const item of files) {
        let exists = true;

        try { await file({ repository: repo, commit: base, path: item.path }); } catch (error) { if ((error as { status?: number }).status !== 404) throw error;

          exists = false; }

        if (item.expected === null ? exists : !exists || item.expected !== base) throw Error('Missing or stale expected version');
      }

      const identity = await owner(), draft = authoringDraft.parse({ version: 1, owner: identity, base, workflow: selected.descriptor.id,
        files: files.map(({ path, text }) => ({ path, text })), catalog: registration ? JSON.stringify({ ...cat, workflows: [...cat.workflows, registration] }) : text, registration: !!registration });
      const id = await remoteDigest(draft), branch = `workflow-drafts/${identity}/${id}`;

      try { await store().createDraft(id, draft); } catch { /* A lost acknowledgement is reconciled only by exact readback. */ }

      const stored = await load(branch, id.slice(0, 40));

      if (stableJson(stored.draft) !== stableJson(draft)) throw Error('Draft creation uncertain; reconcile exact bundle');

      return { workspace: principal.workspace, repo: p.member, branch, commit: id.slice(0, 40), files: files.map(item => item.path), diff: 'Private immutable bundle; deployment unchanged' };
    },
    async validate(branch: string, sha: string) {
      await validate(branch, sha);

      return { valid: true, draft: { branch, commit: sha } };
    },
    async publish(raw: Record<string, unknown>) {
      policy(raw.repo);
      const branch = String(raw.branch), sha = commit.parse(raw.commit), bundle = await validate(branch, sha);
      const { draft, entry, id } = bundle;
      const activation = 'Publication grants no execution permission; explicit standing workflow and native capability grants are required';

      async function reconcile(effect: AuthoringEffect | null) {
        if (!effect) return { state: 'uncertain' as const, activation };

        if (effect.owner !== draft.owner || effect.draft !== id || effect.base !== draft.base) throw Error('Publication effect identity mismatch');

        const target = await head(repo, binding.deployment.branch);
        const comparison = target === effect.candidate ? 'identical' : (await api(`/repos/${repo}/compare/${effect.candidate}...${target}`)).status;

        return { state: comparison === 'ahead' || comparison === 'identical' ? 'published' as const : 'uncertain' as const,
          definition: { repository: repo, commit: effect.candidate, path: entry.definition }, activation };
      }

      const attempted = await store().readEffect(id);

      if (attempted) return reconcile(attempted);

      if (await head(repo, binding.deployment.branch) !== draft.base) throw Error('Deployment advanced; author and validate a new bundle');

      signal.throwIfAborted();
      // Only exact validated files and generated registration enter Git. Drafts,
      // actor identity and runtime/native payloads never enter commit messages.
      const parent = await api(`${route}/commits/${draft.base}`);
      const tree = await api(`${route}/trees`, 'POST', { base_tree: parent.tree.sha,
        tree: [...draft.files.map(item => ({ path: item.path, mode: '100644', type: 'blob', content: item.text })),
          ...(draft.registration ? [{ path: binding.deployment.catalog, mode: '100644', type: 'blob', content: draft.catalog }] : [])] });
      const created = await api(`${route}/commits`, 'POST', { message: 'Publish validated workflow bundle', tree: commit.parse(tree.sha), parents: [draft.base] });
      const candidate = commit.parse(created.sha);
      const effect = authoringEffect.parse({ version: 1, owner: draft.owner, draft: id, base: draft.base, candidate });
      let claimed: boolean;

      try { claimed = await store().createEffect(id, effect); } catch { return reconcile(await store().readEffect(id)); }

      if (!claimed) return reconcile(await store().readEffect(id));

      // A non-force update cannot discard a concurrent target. The candidate's
      // sole parent is the captured base, so intervening commits reject safely.
      try { await api(`${route}/refs/heads/${binding.deployment.branch.split('/').map(encodeURIComponent).join('/')}`, 'PATCH', { sha: candidate, force: false }); } catch { return reconcile(effect); }

      return reconcile(effect);
    },
  };
}
