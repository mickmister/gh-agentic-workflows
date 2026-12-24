import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { workflowProfile, pinnedResources, profileRecords } from '../src/workflow-profile.ts';

function profile() {
  const pin = { repository: 'owner/runtime', commit: 'a'.repeat(40), path: 'workflow.yml' };

  return { version: 2 as const, workspace: 'test', runtime: pin, definition: pin, resources: ['roles/worker.md'],
    github: { repository: 'owner/runtime', workflow: 'workflow-dogfood.yml' as const, installationId: 1 },
    storage: { endpoint: `https://${'a'.repeat(32)}.r2.cloudflarestorage.com`, accountId: 'a'.repeat(32), bucket: 'existing-bucket',
      authorityPrefix: 'workflow/authority/', evidencePrefix: 'workflow/evidence/', accessKey: 'AUTH_ACCESS', secretKey: 'AUTH_SECRET', ttlSeconds: 600 },
    timeoutSeconds: 600, retentionReserveSeconds: 60 };
}

test('profile requires disjoint enforced-prefix credentials and fails closed on missing parent keys', () => {
  const value = profile();

  assert.equal(workflowProfile.safeParse(value).success, true);
  assert.equal(workflowProfile.safeParse({ ...value, storage: { ...value.storage, evidencePrefix: 'workflow/authority/sub/' } }).success, false);
  assert.equal(workflowProfile.safeParse({ ...value, storage: { ...value.storage, ttlSeconds: 60 } }).success, false);
  assert.throws(() => profileRecords(value, {}, new AbortController().signal), /parent credentials/);
});
test('legacy v1 dedicated Actions binding remains valid and cannot silently become scoped v1', () => {
  const { storage: _storage, ...base } = profile();
  const legacy = { ...base, version: 1, authority: { provider: 'r2', endpoint: `https://${'a'.repeat(32)}.r2.cloudflarestorage.com`,
    bucket: 'authority', scope: 'test', accessKey: 'AUTH_ACCESS', secretKey: 'AUTH_SECRET', enforcement: 'dedicated-bucket-credential' },
    evidence: { bucket: 'evidence', accessKey: 'EVIDENCE_ACCESS', secretKey: 'EVIDENCE_SECRET', private: true } };

  assert.equal(workflowProfile.safeParse(legacy).success, true);
  assert.equal(workflowProfile.safeParse({ ...legacy, github: undefined }).success, false);
  assert.equal(workflowProfile.safeParse({ ...legacy, evidence: { ...legacy.evidence, bucket: 'authority' } }).success, false);
  assert.equal(workflowProfile.safeParse({ ...profile(), version: 1 }).success, false);
  assert.throws(() => profileRecords(workflowProfile.parse(legacy), { AUTH_ACCESS: 'same', EVIDENCE_ACCESS: 'same', AUTH_SECRET: 'a', EVIDENCE_SECRET: 'b' }, new AbortController().signal), /Separate dedicated/);
});
test('pinned resources read Git object bytes, reject changed pins and unlisted resources', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workflow-resource-'));

  try {
    const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();

    git('init', '-q'); await mkdir(join(root, 'roles')); await writeFile(join(root, 'roles/worker.md'), 'Pinned prompt');
    git('add', 'roles/worker.md'); git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Fixture only');
    const value = profile();

    value.definition = { ...value.definition, commit: git('rev-parse', 'HEAD') };
    const resource = pinnedResources(root, value), parent = { value: { receipt: { resolved: { definition: value.definition } } } } as any;

    await writeFile(join(root, 'roles/worker.md'), 'Mutable attacker prompt');
    assert.equal((await resource(parent, 'roles/worker.md')).text, 'Pinned prompt');
    await assert.rejects(resource(parent, 'unlisted.md'), /closure/);
    await assert.rejects(resource({ value: { receipt: { resolved: { definition: { ...value.definition, commit: 'b'.repeat(40) } } } } } as any, 'roles/worker.md'), /closure/);
    await assert.rejects(resource(parent, '../secret'), /bounded relative path/i);
  } finally { await rm(root, { recursive: true, force: true }); }
});
