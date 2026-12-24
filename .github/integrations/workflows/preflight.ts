import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { actionsProfile } from '../../../packages/workflow-runtime/src/actions-profile.ts';
import { pinnedResources, profileStorage } from '../../../packages/workflow-runtime/src/workflow-profile.ts';
import { gitDeploymentTransport } from '../../../packages/workflow-tools/src/deployment-git.ts';
import { digest } from '../../../packages/workflow-tools/src/admission.ts';
import { GitHub } from './github.ts';

const workflowBindings = new Set(['S3_CACHE_ACCESS_KEY_ID', 'S3_CACHE_SECRET_ACCESS_KEY',
  'WORKFLOW_AUTH_ACCESS', 'WORKFLOW_AUTH_SECRET', 'WORKFLOW_EVIDENCE_ACCESS', 'WORKFLOW_EVIDENCE_SECRET']);

export type ReadAPI = (path: string) => Promise<any>;

/** Read-only diagnostics. No authority, token minting, admission, dispatch or storage I/O. */
export async function preflight(raw: unknown, options: { checkout: string; env: NodeJS.ProcessEnv;
  mode: 'setup' | 'runner'; api?: ReadAPI }) {
  const errors: string[] = [];
  const result = actionsProfile.safeParse(raw);

  if (!result.success) return { ok: false, qualification: 'not-qualified', errors: ['Invalid Actions profile; validate pins, storage, grants and identity fields (values withheld)'] };

  const profile = result.data, p = profile.execution, env = options.env;
  const refs = p.version === 2 ? [p.storage.accessKey, p.storage.secretKey]
    : [p.authority.accessKey, p.authority.secretKey, p.evidence.accessKey, p.evidence.secretKey];

  for (const ref of refs) {
    if (!workflowBindings.has(ref)) errors.push(`Credential reference ${ref} is not bound by workflow-dogfood.yml; configure an explicit trusted step binding`);

    if (!env[ref]) errors.push(`Missing configured credential binding: ${ref}`);
  }

  if (refs.every(ref => env[ref])) {
    try { profileStorage(p, env); } catch { errors.push('Storage credential configuration refused; v1 requires separate restricted credentials, v2 requires parent bindings'); }
  }

  if (p.retentionReserveSeconds >= p.timeoutSeconds) errors.push('Retention reserve must be less than execution timeout');

  if (p.runtime.path !== '.github/workflows/workflow-dogfood.yml') errors.push('Runtime path must be .github/workflows/workflow-dogfood.yml');

  if (/^0+$/.test(p.runtime.commit)) errors.push('Replace placeholder runtime/definition commit with an exact reviewed Git commit');

  try {
    const transport = gitDeploymentTransport(options.checkout, p.runtime.repository, AbortSignal.timeout(15000));

    await transport.read({ ...p.runtime, maxBytes: 128000 });
    const graph = await transport.read({ ...p.definition, maxBytes: 128000 }) as { text: string };
    const resource = pinnedResources(options.checkout, p);
    const parent = { value: { receipt: { resolved: { definition: p.definition } } } } as Parameters<typeof resource>[0];

    for (const ref of p.resources) await resource(parent, ref);
    const refsInGraph = new Set<string>();

    const walk = (value: unknown, depth = 0) => {
      if (depth > 64) throw Error('Graph nesting exceeds bound');

      if (!value || typeof value !== 'object') return;

      for (const [key, child] of Object.entries(value)) {
        if (['prompt_ref', 'tool_policy_ref', 'result_schema_ref'].includes(key)) {
          if (typeof child !== 'string') throw Error('Invalid resource reference');

          refsInGraph.add(child);
        } else walk(child, depth + 1);
      }
    };

    walk(parse(graph.text, { maxAliasCount: 0 }));
    for (const ref of refsInGraph) if (!p.resources.includes(ref)) errors.push('Pinned graph resource missing from profile allowlist');
  } catch { errors.push('Pinned Git runtime/definition/resources unavailable or invalid; fetch the exact reviewed commit and verify regular blob allowlist'); }

  if (options.mode === 'runner') {
    const expected = { WORKFLOW_PROFILE_DIGEST: digest(profile), GITHUB_REPOSITORY: p.runtime.repository,
      GITHUB_SHA: p.runtime.commit, GITHUB_REF: `refs/heads/${profile.dispatchBranch}`, GITHUB_JOB: 'native' };

    for (const [key, value] of Object.entries(expected)) if (env[key] !== value) errors.push(`Runner tuple mismatch: ${key}`);

    if (!profile.members.includes(env.GITHUB_ACTOR_ID ?? '')) errors.push('Runner actor is not a configured member');

    for (const key of ['GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT']) if (!/^[1-9]\d*$/.test(env[key] ?? '')) errors.push(`Runner requires positive numeric ${key}`);

    if (!/^[a-f0-9]{64}$/.test(env.WORKFLOW_EXECUTION ?? '')) errors.push('Runner requires retained WORKFLOW_EXECUTION handle');

    if (!env.GITHUB_TOKEN) errors.push('Runner requires GITHUB_TOKEN for independent provider run verification');
  }

  let metadata = 'not-checked';

  if (options.api) {
    try {
      const head = await options.api(`/repos/${p.runtime.repository}/git/ref/heads/${profile.dispatchBranch.split('/').map(encodeURIComponent).join('/')}`);

      if (head.object?.sha !== p.runtime.commit) errors.push('GitHub runtime dispatch branch does not match pinned commit');

      const workflow = await options.api(`/repos/${p.runtime.repository}/actions/workflows/workflow-dogfood.yml`);

      if (workflow.state !== 'active' || workflow.path !== p.runtime.path) errors.push('GitHub workflow must be active at the configured runtime path');

      // The runner's GITHUB_TOKEN is runtime-repository scoped, not a source token.
      // Cross-repository source visibility is checked only with the operator token.
      if (options.mode === 'setup') {
        const source = await options.api(`/repos/${profile.source.repository}/git/ref/heads/${profile.source.branch.split('/').map(encodeURIComponent).join('/')}`);

        if (!/^[a-f0-9]{40}$/.test(source.object?.sha ?? '')) errors.push('GitHub source branch is unavailable');
      }

      if (options.mode === 'runner') {
        const run = await options.api(`/repos/${p.runtime.repository}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT}`);

        if (String(run.actor?.id) !== env.GITHUB_ACTOR_ID || run.head_sha !== p.runtime.commit || run.event !== 'workflow_dispatch') errors.push('GitHub runner actor/runtime/event mismatch');
      }

      metadata = 'operator-metadata-only';
    } catch { errors.push('Read-only GitHub metadata verification failed; check token repository visibility and Actions read permission'); metadata = 'failed'; }
  }

  return { ok: errors.length === 0, qualification: 'not-qualified', mode: options.mode, profileDigest: digest(profile),
    metadata, errors, remaining: ['App USER identity/installation/repository role authorization at service boundary',
      'Provider storage scope/CAS/expiry qualification and private evidence retention', 'Actual retained native Actions execution and acceptance'] };
}

async function main() {
  const [mode, file, flag, ...extra] = process.argv.slice(2);

  if (!['setup', 'runner'].includes(mode) || !file || (flag !== undefined && flag !== '--github') || extra.length) throw Error('usage');

  const text = await readFile(file, 'utf8');

  if (Buffer.byteLength(text) > 128000) throw Error('bound');

  const github = new GitHub();
  const report = await preflight(JSON.parse(text), { checkout: process.cwd(), env: process.env, mode: mode as 'setup' | 'runner',
    ...(flag ? { api: (path: string) => github.api(path, process.env.GITHUB_TOKEN ?? '', 'GET') } : {}) });

  console.log(JSON.stringify(report));

  if (!report.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => { console.log(JSON.stringify({ ok: false, qualification: 'not-qualified', errors: ['Preflight refused: use setup|runner PROFILE.json [--github]; bounded readable JSON and trusted checkout required (values withheld)'] })); process.exitCode = 1; });
}
