// Neutral GitHub adapter. Role evidence is fetched from GitHub, never from
// workflow inputs, repository variables or a methodology reviewer list.
export async function authorizeRepositoryActor(env = process.env, fetcher = fetch) {
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repository, GITHUB_ACTOR: login, GITHUB_ACTOR_ID: actor } = env;

  if (!token || !repository || !/^[\w.-]+\/[\w.-]+$/.test(repository) || !login || !actor || !/^\d+$/.test(actor)) throw new Error('Authenticated GitHub actor context required');

  const get = async (path: string) => {
    const response = await fetcher(`https://api.github.com${path}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000) });

    if (!response.ok) throw new Error('GitHub role verification unavailable; refusing operation');

    return response.json();
  };

  const user = await get(`/users/${encodeURIComponent(login)}`);
  const permission = await get(`/repos/${repository}/collaborators/${encodeURIComponent(login)}/permission`);

  if (String(user.id) !== actor || !['write', 'maintain', 'admin'].includes(permission.permission)) throw new Error('Verified repository write/maintain/admin actor required');

  return { actor: `github:${actor}`, repository, role: permission.permission };
}

/** Operator policy is not dispatch input. Every requested source must match an
 * exact allowed repository/branch/effect, even for a valid repository writer. */
export async function authorizeOperation(env = process.env, fetcher = fetch) {
  const actor = await authorizeRepositoryActor(env, fetcher);
  const policy = JSON.parse(env.WORKFLOW_OPERATION_POLICY ?? 'null');
  const operation = env.WORKFLOW_OPERATION;

  if (!policy || !operation || policy.repository !== actor.repository || !Array.isArray(policy.operations) || !policy.operations.includes(operation)
    || !Array.isArray(policy.sources)) throw Error('Missing trusted operation/source policy');

  const request = JSON.parse(env.PROJECT_CACHE_REQUEST ?? env.WORKFLOW_REQUEST ?? env.DEVELOPMENT_REQUEST ?? '{}');

  if (env.EXPECTED_ENGINE && env.EXPECTED_ENGINE !== env.GITHUB_SHA) throw Error('Pinned engine mismatch');

  const sources = request.sources ?? []; // Legacy workflow requests without branch are denied below.

  if (env.DEVELOPMENT_REQUEST && (!policy.workspaces?.includes(env.REVIEW_WORKSPACE) || !policy.members?.includes(request.member))) throw Error('Development member scope denied');

  if (!Array.isArray(sources)) throw Error('Invalid source scope');

  for (const source of sources) {
    if (!policy.sources.some((grant: any) => grant.repository === source.repository && (source.branch ? grant.branch === source.branch : /^[a-f0-9]{40}$/.test(source.commit ?? '') && grant.commit === source.commit)
      && Array.isArray(grant.effects) && grant.effects.includes(operation))) throw Error('Source operation scope denied');
  }

  if (env.WORKFLOW_REQUEST && (!policy.workspaces?.includes(env.REVIEW_WORKSPACE) || !policy.definitions?.some((pin: any) =>
    pin.repository === request.workflow?.repository && pin.commit === request.workflow?.commit && pin.path === request.workflow?.path))) throw Error('Workspace/definition scope denied');

  return actor;
}

/** Recheck restored trusted workspace membership before legacy source effects. */
export function authorizeDevelopmentMember(member: { repository: string; path: string; branch?: string }, env = process.env) {
  const policy = JSON.parse(env.WORKFLOW_OPERATION_POLICY ?? 'null');

  if (!member.branch || !policy?.members?.includes(member.path) || !policy.sources?.some((grant: any) => grant.repository === member.repository && grant.branch === member.branch && grant.effects?.includes(env.WORKFLOW_OPERATION))) throw Error('Restored development source scope denied');
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href) await authorizeOperation();
