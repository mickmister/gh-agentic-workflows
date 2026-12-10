import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { workflowProfile, pinnedResources, profileRecords } from '../src/workflow-profile.ts';

function profile() {
  const pin = { repository: 'owner/runtime', commit: 'a'.repeat(40), path: 'workflow.yml' };
  return { version: 1 as const, workspace: 'test', runtime: pin, definition: pin, resources: ['roles/worker.md'],
    github: { repository: 'owner/runtime', workflow: 'workflow-dogfood.yml' as const, installationId: 1 },
    authority: { provider: 'r2' as const, endpoint: 'https://example.invalid', bucket: 'authority', scope: 'test', accessKey: 'AUTH_ACCESS', secretKey: 'AUTH_SECRET', enforcement: 'dedicated-bucket-credential' as const },
    evidence: { bucket: 'evidence', accessKey: 'EVIDENCE_ACCESS', secretKey: 'EVIDENCE_SECRET', private: true as const },
    timeoutSeconds: 600, retentionReserveSeconds: 60 };
}
test('profile refuses shared authority/evidence bindings and fails closed on missing or reused credentials', () => {
  const value = profile();
  assert.equal(workflowProfile.safeParse(value).success, true);
  assert.equal(workflowProfile.safeParse({ ...value, evidence: { ...value.evidence, bucket: 'authority' } }).success, false);
  assert.equal(workflowProfile.safeParse({ ...value, evidence: { ...value.evidence, accessKey: 'AUTH_ACCESS' } }).success, false);
  assert.throws(() => profileRecords(value, {}, new AbortController().signal), /Separate dedicated/);
  assert.throws(() => profileRecords(value, { AUTH_ACCESS: 'same', EVIDENCE_ACCESS: 'same', AUTH_SECRET: 'one', EVIDENCE_SECRET: 'two' }, new AbortController().signal), /Separate dedicated/);
});
test('pinned resources read Git object bytes, reject changed pins and unlisted resources', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workflow-resource-'));
  try {
    const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
    git('init', '-q'); await mkdir(join(root, 'roles')); await writeFile(join(root, 'roles/worker.md'), 'Pinned prompt');
    git('add', 'roles/worker.md'); git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Fixture only');
    const value = profile(); value.definition = { ...value.definition, commit: git('rev-parse', 'HEAD') };
    const resource = pinnedResources(root, value), parent = { value: { receipt: { resolved: { definition: value.definition } } } } as any;
    await writeFile(join(root, 'roles/worker.md'), 'Mutable attacker prompt');
    assert.equal((await resource(parent, 'roles/worker.md')).text, 'Pinned prompt');
    await assert.rejects(resource(parent, 'unlisted.md'), /closure/);
    await assert.rejects(resource({ value: { receipt: { resolved: { definition: { ...value.definition, commit: 'b'.repeat(40) } } } } } as any, 'roles/worker.md'), /closure/);
    await assert.rejects(resource(parent, '../secret'), /bounded relative path/i);
  } finally { await rm(root, { recursive: true, force: true }); }
});
