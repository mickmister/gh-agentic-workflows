import { createServer } from 'node:http';
import { z } from 'zod';
import { AdmissionAuthority, digest } from '../../workflow-tools/src/admission.ts';
import { workflowServices } from '../../workflow-tools/src/workflow-services.ts';
import { invoke } from '../../workflow-tools/src/definitions.ts';
import { developmentInput, descriptor } from '../../workflow-tools/src/contracts.ts';
import type { ActionsProfile } from './actions-profile.ts';

const requestSchema = z.strictObject({ tool: z.enum(['workflow_list', 'workflow_describe', 'workflow_validate', 'workflow_run', 'workflow_status', 'workflow_evidence']),
  installationId: z.number().int().positive(), workspace: z.string(), input: z.record(z.string(), z.unknown()) });

/** GitHub user token is reauthenticated here; browser principal projections are never trusted.
 * Production API origin is fixed. An injected fetch is for isolated tests only. */
export function actionsService(profile: ActionsProfile, authority: AdmissionAuthority, fetcher: typeof fetch = fetch) {
  return async (request: Request): Promise<Response> => {
    const origin = request.headers.get('origin');
    const headers: Record<string, string> = origin && profile.origins.includes(origin) ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {};

    if (origin && !profile.origins.includes(origin)) return new Response('Origin denied', { status: 403 });

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...headers, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'Authorization, Content-Type' } });

    try {
      if (new URL(request.url).pathname !== '/v1/workflow' || request.method !== 'POST') return new Response('Not found', { status: 404 });

      const bearer = request.headers.get('authorization');

      if (!bearer || bearer.length > 1100 || !/^Bearer (?:ghu_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|ghp_[A-Za-z0-9]+)$/.test(bearer)) throw Error('GitHub user token required');

      const pat = !bearer.startsWith('Bearer ghu_');
      const text = await request.text();

      if (Buffer.byteLength(text) > 32000) throw Error('Request exceeds bound');

      const input = requestSchema.parse(JSON.parse(text));
      const p = profile.execution;

      if (input.workspace !== p.workspace || input.installationId !== p.github.installationId) throw Error('Workspace/installation denied');

      const api = async (route: string, method = 'GET', body?: unknown) => {
        const response = await fetcher(`https://api.github.com${route}`, { method, headers: { authorization: bearer, accept: 'application/vnd.github+json', 'content-type': 'application/json', 'x-github-api-version': '2022-11-28' },
          body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]), redirect: 'error' });

        if (!response.ok) throw Error(`GitHub ${method} verification/transport failed (${response.status})`);

        return response.status === 204 ? null : response.json();
      };

      const user = await api('/user');

      if (!profile.members.includes(String(user.id)) || typeof user.login !== 'string') throw Error('Workspace member denied');

      let repos: any;

      if (!pat) {
        const installs = await api('/user/installations?per_page=100');
        const install = installs.installations?.find((i: any) => i.id === input.installationId && i.app_id === profile.appId);

        if (install?.permissions?.actions !== 'write') throw Error('App installation Actions grant denied');

        repos = await api(`/user/installations/${input.installationId}/repositories?per_page=100`);
      }

      for (const repository of new Set([p.runtime.repository, profile.source.repository])) {
        if (!pat && !repos.repositories?.some((r: any) => r.full_name === repository)) throw Error('Installation repository denied');

        if (pat) {
          const visible = await api(`/repos/${repository}`);

          if (visible.full_name !== repository) throw Error('PAT repository denied');

          // Confirm Actions read access without dispatching any work. GitHub
          // enforces the PAT Actions write scope on the actual dispatch below.
          await api(`/repos/${repository}/actions/workflows?per_page=1`);
        }

        const permission = await api(`/repos/${repository}/collaborators/${encodeURIComponent(user.login)}/permission`);

        if (!['write', 'maintain', 'admin'].includes(permission.permission)) throw Error('Repository role denied');
      }

      const principal = { kind: pat ? 'github-pat-user' as const : 'github-app-user' as const, userId: String(user.id), installationId: input.installationId,
        repository: p.runtime.repository, workspace: p.workspace, policyDigest: digest(profile), role: 'write' as const, actions: 'write' as const, sourceEffects: [profile.source.member] };
      const services = workflowServices(authority, {
        async principal() { return principal; },
        async catalog() { return [descriptor.parse({ id: 'development', title: 'Bounded development', definition: p.definition,
          inputSchema: { type: 'object' }, outputSchema: { type: 'object' }, capabilities: ['agent-invocation'], effects: 'source-write', qualification: ['Requires qualified deployment and separately restricted R2 bindings'] })]; },
        async resolve(intent) {
          if (intent.workflow !== 'development') throw Error('Unknown deployment');

          const authored = developmentInput.parse(intent.input);

          if (authored.repos.length !== 1 || authored.repos[0] !== profile.source.member) throw Error('Source member denied');

          // Repository, branch, effects and check command all come from trusted profile, never caller input.
          const head = await api(`/repos/${profile.source.repository}/git/ref/heads/${profile.source.branch.split('/').map(encodeURIComponent).join('/')}`);

          if (!/^[a-f0-9]{40}$/.test(head.object?.sha)) throw Error('Invalid source resolution');

          return { intent, runtime: p.runtime, definition: p.definition, sources: [{ repo: profile.source.member, repository: profile.source.repository, commit: head.object.sha, base: head.object.sha }],
            policies: { standaloneResult: 'receipt', onboardingStorage: 'configured-store', workflowPublication: 'explicit' } };
        },
        async dispatch(current) {
          // GitHub workflow_dispatch accepts a branch/tag, not an arbitrary SHA.
          // Verify configured branch now; runner rejects any subsequent movement.
          const runtimeHead = await api(`/repos/${p.runtime.repository}/git/ref/heads/${profile.dispatchBranch.split('/').map(encodeURIComponent).join('/')}`);

          if (runtimeHead.object?.sha !== p.runtime.commit) throw Error('Pinned runtime branch moved');

          // Attempt is already retained. Transport ambiguity is never retried.
          await api(`/repos/${p.runtime.repository}/actions/workflows/workflow-dogfood.yml/dispatches`, 'POST', {
            ref: profile.dispatchBranch, inputs: { execution: current.value.receipt.id, profile_digest: digest(profile) } });
        },
        async evidence(current) { return { state: current.value.receipt.state, result: current.value.receipt.result ?? {}, rawAccess: 'private-evidence-bucket' }; },
      });
      const result = await invoke({ actor: `github:${user.id}`, callId: crypto.randomUUID(), signal: request.signal,
        async authorize(_tool, args) { if (args.workspace !== undefined && args.workspace !== p.workspace) throw Error('Workspace denied'); }, services }, input.tool, input.input);

      return Response.json(result, { headers });
    } catch { return Response.json({ error: 'Workflow request denied or transport uncertain; retry same logical key only' }, { status: 403, headers }); }
  };
}

/** Bind behind an operator-provided TLS reverse proxy; never bind public cleartext. */
export function serveActionsService(profile: ActionsProfile, handler: ReturnType<typeof actionsService>) {
  const server = createServer(async (req, res) => {
    const controller = new AbortController();

    req.on('aborted', () => controller.abort());
    let size = 0; const chunks: Buffer[] = [];

    for await (const chunk of req) { size += chunk.length;

      if (size > 32000) { res.writeHead(413); res.end();

        return; }

      chunks.push(chunk); }

    const response = await handler(new Request(`http://localhost${req.url}`, { method: req.method, headers: req.headers as Record<string, string>,
      ...(req.method === 'POST' ? { body: Buffer.concat(chunks) } : {}), signal: controller.signal }));

    res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(Buffer.from(await response.arrayBuffer()));
  });

  server.requestTimeout = 30000; server.headersTimeout = 15000;
  server.listen(profile.service.port, profile.service.host);

  return server;
}

/** Concrete caller; token stays in trusted Connections token storage, not tool arguments. */
export function workflowServiceClient(url: string, token: () => Promise<string>, fetcher: typeof fetch = fetch) {
  const endpoint = new URL(url);

  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) throw Error('HTTPS workflow service required');

  return async (request: z.infer<typeof requestSchema>, signal: AbortSignal) => {
    const response = await fetcher(endpoint, { method: 'POST', headers: { authorization: `Bearer ${await token()}`, 'content-type': 'application/json' }, body: JSON.stringify(request), signal, redirect: 'error' });

    if (!response.ok) throw Error('Workflow service denied or uncertain');

    return response.json();
  };
}
