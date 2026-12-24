import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { preflight, type ReadAPI } from '../preflight.ts';
import { actionsProfile } from '../../../../packages/workflow-runtime/src/actions-profile.ts';
import { profileStorage } from '../../../../packages/workflow-runtime/src/workflow-profile.ts';
import { digest } from '../../../../packages/workflow-tools/src/admission.ts';

const checkout = process.cwd();
const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

async function fixture() {
  const raw = JSON.parse(await readFile('config/workflow-actions.example.json', 'utf8'));

  raw.execution.runtime.commit = sha; raw.execution.definition.commit = sha;

  return actionsProfile.parse(raw);
}

async function workflowEnvironment(name: string) {
  const workflow = parse(await readFile('.github/workflows/workflow-dogfood.yml', 'utf8'));
  const step = workflow.jobs.native.steps.find((s: any) => s.name === name);
  const secrets: Record<string, string> = { S3_CACHE_ACCESS_KEY_ID: 'sentinel-parent-access', S3_CACHE_SECRET_ACCESS_KEY: 'sentinel-parent-secret' };
  const env: NodeJS.ProcessEnv = { ...workflow.jobs.native.env };

  for (const [key, value] of Object.entries(step.env ?? {})) {
    const match = /^\$\{\{ secrets\.([A-Z_]+) \}\}$/.exec(String(value));

    env[key] = match ? secrets[match[1]] ?? '' : String(value);
  }

  return { workflow, env };
}

function tokenPayload(token: string) {
  return JSON.parse(Buffer.from(Buffer.from(token, 'base64').toString().slice(4).split('.')[1], 'base64url').toString());
}

test('actual trusted Actions step bindings derive distinct expiring v2 prefix credentials; never exposed in diagnostics', async () => {
  const profile = await fixture();

  for (const name of ['Read-only runner deployment preflight', 'Run retained native execution', 'Retain private observations without replay or publication']) {
    const { env, workflow } = await workflowEnvironment(name);

    assert.equal(workflow.jobs.native.env.S3_CACHE_SECRET_ACCESS_KEY, undefined, 'parent not job-wide during install/tool bootstrap');
    const storage = profileStorage(profile.execution, env);

    assert.ok('sessionToken' in storage.authority.credentials);
    const authority = storage.authority.credentials as { sessionToken: string; secretAccessKey: string };
    const evidence = storage.evidence.credentials as { sessionToken: string; secretAccessKey: string };

    assert.notEqual(authority.secretAccessKey, env.S3_CACHE_SECRET_ACCESS_KEY);
    assert.notEqual(authority.secretAccessKey, evidence.secretAccessKey);
    const claims = tokenPayload(authority.sessionToken), other = tokenPayload(evidence.sessionToken);

    assert.deepEqual(claims.paths.prefixPaths, ['example/authority/']);
    assert.deepEqual(other.paths.prefixPaths, ['example/evidence/']);
    assert.equal(claims.exp - claims.iat, 3600);
    const report = await preflight(profile, { checkout, env, mode: 'setup' });

    assert.equal(report.ok, true, JSON.stringify(report)); assert.equal(report.qualification, 'not-qualified');
    const serialized = JSON.stringify(report);

    for (const secret of [env.S3_CACHE_ACCESS_KEY_ID!, env.S3_CACHE_SECRET_ACCESS_KEY!, authority.secretAccessKey, authority.sessionToken]) assert.ok(!serialized.includes(secret));
  }
});
test('missing configured v2 bindings refuse explicitly; legacy v1 is not reinterpreted or given a parent fallback', async () => {
  const profile = await fixture();
  const missing = await preflight(profile, { checkout, env: {}, mode: 'setup' });

  assert.equal(missing.ok, false); assert.ok(missing.errors.some(e => e.includes('Missing configured credential binding: S3_CACHE_SECRET_ACCESS_KEY')));
  assert.throws(() => profileStorage(profile.execution, {}), /parent credentials/);

  if (profile.execution.version !== 2) throw Error('Expected v2 fixture');

  const custom = { ...profile, execution: { ...profile.execution, storage: { ...profile.execution.storage, accessKey: 'UNBOUND_PARENT_ACCESS' } } };
  const unbound = await preflight(custom, { checkout, env: { UNBOUND_PARENT_ACCESS: 'sentinel-custom', S3_CACHE_SECRET_ACCESS_KEY: 'sentinel-secret' }, mode: 'setup' });

  assert.equal(unbound.ok, false);
  assert.ok(unbound.errors.some(e => e.includes('UNBOUND_PARENT_ACCESS is not bound')));
  assert.ok(!JSON.stringify(unbound).includes('sentinel-custom'));
  const { storage: _storage, ...base } = profile.execution as Extract<typeof profile.execution, { version: 2 }>;
  const legacy = actionsProfile.parse({ ...profile, execution: { ...base, version: 1,
    authority: { provider: 'r2', endpoint: 'https://example.invalid', bucket: 'authority', scope: 'test', accessKey: 'WORKFLOW_AUTH_ACCESS', secretKey: 'WORKFLOW_AUTH_SECRET', enforcement: 'dedicated-bucket-credential' },
    evidence: { bucket: 'evidence', accessKey: 'WORKFLOW_EVIDENCE_ACCESS', secretKey: 'WORKFLOW_EVIDENCE_SECRET', private: true } } });
  const { env } = await workflowEnvironment('Run retained native execution');

  assert.equal((await preflight(legacy, { checkout, env, mode: 'setup' })).ok, false);
  Object.assign(env, { WORKFLOW_AUTH_ACCESS: 'old-authority', WORKFLOW_AUTH_SECRET: 'old-secret', WORKFLOW_EVIDENCE_ACCESS: 'old-evidence', WORKFLOW_EVIDENCE_SECRET: 'other-secret' });
  assert.equal((await preflight(legacy, { checkout, env, mode: 'setup' })).ok, true);
  const storage = profileStorage(legacy.execution, env);

  assert.equal(storage.authority.bucket, 'authority'); assert.equal(storage.evidence.bucket, 'evidence');
  assert.equal('sessionToken' in storage.authority.credentials, false);
  env.WORKFLOW_EVIDENCE_SECRET = env.WORKFLOW_AUTH_SECRET;
  assert.equal((await preflight(legacy, { checkout, env, mode: 'setup' })).ok, false);
});
test('read-only metadata and runner checks require exact pins and member tuple, never admit or dispatch', async () => {
  const profile = await fixture(), { env } = await workflowEnvironment('Read-only runner deployment preflight');

  Object.assign(env, { WORKFLOW_PROFILE_DIGEST: digest(profile), GITHUB_REPOSITORY: profile.execution.runtime.repository,
    GITHUB_SHA: sha, GITHUB_REF: `refs/heads/${profile.dispatchBranch}`, GITHUB_JOB: 'native', GITHUB_ACTOR_ID: profile.members[0],
    GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '1', WORKFLOW_EXECUTION: 'a'.repeat(64), GITHUB_TOKEN: 'sentinel-github' });
  const routes: string[] = [];

  const api: ReadAPI = async path => {
    routes.push(path);
    assert.ok(!/dispatches|access_tokens/.test(path));

    if (path.includes('/git/ref/heads/')) return { object: { sha } };

    if (path.includes('/actions/workflows/')) return { state: 'active', path: profile.execution.runtime.path };

    if (path.includes('/attempts/')) return { actor: { id: Number(profile.members[0]) }, head_sha: sha, event: 'workflow_dispatch' };

    throw Error('Unexpected route');
  };

  const report = await preflight(profile, { checkout, env, mode: 'runner', api });

  assert.equal(report.ok, true); assert.equal(report.metadata, 'operator-metadata-only'); assert.equal(routes.length, 3);
  assert.ok(routes.every(path => !path.includes(`/repos/${profile.source.repository}/`)), 'runtime runner token must not require cross-repository source visibility');
  routes.length = 0;
  assert.equal((await preflight(profile, { checkout, env, mode: 'setup', api })).ok, true);
  assert.equal(routes.length, 3);
  assert.ok(routes.some(path => path.includes(`/repos/${profile.source.repository}/`)));

  for (const key of ['WORKFLOW_PROFILE_DIGEST', 'GITHUB_REPOSITORY', 'GITHUB_SHA', 'GITHUB_REF', 'GITHUB_JOB', 'GITHUB_ACTOR_ID', 'GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT', 'WORKFLOW_EXECUTION', 'GITHUB_TOKEN']) {
    assert.equal((await preflight(profile, { checkout, env: { ...env, [key]: '' }, mode: 'runner' })).ok, false, key);
  }

  const badApi: ReadAPI = async () => ({ object: { sha: 'b'.repeat(40) }, state: 'disabled', actor: { id: 999 }, event: 'push' });

  assert.equal((await preflight(profile, { checkout, env, mode: 'runner', api: badApi })).ok, false);

  const denied: ReadAPI = async () => { throw Error('sentinel-github provider response'); };

  const failure = await preflight(profile, { checkout, env, mode: 'runner', api: denied });

  assert.equal(failure.ok, false); assert.ok(!JSON.stringify(failure).includes('sentinel-github'));
});
test('resources and profile identity errors are refused, including graph allowlist omissions', async () => {
  const profile = await fixture(), { env } = await workflowEnvironment('Run retained native execution');

  for (const raw of [
    { ...profile, members: [] },
    { ...profile, source: { ...profile.source, effects: ['read'] } },
    { ...profile, execution: { ...profile.execution, runtime: { ...profile.execution.runtime, path: 'wrong.yml' } } },
    { ...profile, execution: { ...profile.execution, resources: ['../secret'] } },
    { ...profile, execution: { ...profile.execution, github: { ...profile.execution.github, repository: 'other/runtime' } } },
    { ...profile, execution: { ...profile.execution, definition: { ...profile.execution.definition, commit: 'b'.repeat(40) } } },
    { ...profile, execution: { ...profile.execution, resources: profile.execution.resources.slice(1) } },
    { ...profile, execution: { ...profile.execution, resources: ['not-found.md'] } },
  ]) assert.equal((await preflight(raw, { checkout, env, mode: 'setup' })).ok, false);
});
test('CLI uses bounded JSON diagnostics and refuses example/dummy environment without live qualification', () => {
  const result = spawnSync(process.execPath, ['--experimental-strip-types', '.github/integrations/workflows/preflight.ts', 'setup', 'config/workflow-actions.example.json'], { encoding: 'utf8', env: { PATH: process.env.PATH }, timeout: 20000 });

  assert.equal(result.status, 1); const report = JSON.parse(result.stdout);

  assert.equal(report.ok, false); assert.equal(report.qualification, 'not-qualified');
  assert.ok(report.errors.some((e: string) => e.includes('Missing configured credential binding')));
});
