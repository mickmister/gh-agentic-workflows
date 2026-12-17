import { z } from 'zod';
import { name } from '../../workflow-tools/src/contracts.ts';
import { remoteBinding, type RemoteBinding } from '../../workflow-tools/src/remote-github.ts';
// Installation grants are alternatives, not an all-required workspace roster.
// Member aliases are scoped by the authenticated manifest, never a grant.
export const installationBinding = remoteBinding.omit({ workspace: true, sources: true }).extend({
  sources: z.array(z.strictObject({ member: name, repository: remoteBinding.shape.sources.element.shape.repository,
    branch: remoteBinding.shape.sources.element.shape.branch })).min(1).max(64),
});
export type WorkspaceManifest = { workspace: string; repositories: { path: string; branch: string; remotes: { url: string }[] }[] };
export function githubManifestRepository(raw: string) {
  // Parse identity only. All actual network Git effects still use App-token HTTPS.
  const match = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(raw);
  if (!match || match[1].split('/').some(part => part === '.' || part === '..')) throw Error('Unsupported GitHub manifest remote identity');
  return match[1];
}
export function bindDiscoveredWorkspace(grants: z.infer<typeof installationBinding>, workspace: string, manifest: WorkspaceManifest): RemoteBinding {
  if (manifest.workspace !== workspace || !Array.isArray(manifest.repositories) || manifest.repositories.length > 16) throw Error('Discovered workspace/source mapping denied');
  const sources: RemoteBinding['sources'] = [], executionSources: NonNullable<RemoteBinding['execution']>['sources'] = [];
  for (const member of manifest.repositories) {
    const alias = name.parse(member.path);
    if (!Array.isArray(member.remotes) || member.remotes.length === 0 || member.remotes.length > 16) throw Error('Ambiguous manifest remotes');
    const identities = new Set(member.remotes.map(remote => githubManifestRepository(remote.url)));
    if (identities.size !== 1) throw Error('Ambiguous manifest remotes');
    const repository = [...identities][0];
    if (!member.branch?.startsWith('refs/heads/')) throw Error('Manifest branch ref required');
    const branch = member.branch.slice('refs/heads/'.length);
    if (!grants.sources.some(grant => grant.repository === repository && grant.branch === branch)) throw Error('Discovered workspace/source mapping denied');
    sources.push({ member: alias, repository, branch });
    if (grants.execution) {
      const effects = grants.execution.sources.filter(grant => grant.repository === repository && grant.branch === branch);
      if (!effects.length || new Set(effects.map(effect => JSON.stringify(effect.check))).size !== 1) throw Error('Current workspace check/publication grants denied');
      executionSources.push({ ...effects[0], member: alias });
    }
  }
  if (new Set(sources.map(source => source.member)).size !== sources.length) throw Error('Duplicate discovered source member');
  return remoteBinding.parse({ ...grants, workspace, sources, ...(grants.execution ? { execution: { ...grants.execution, sources: executionSources } } : {}) });
}
