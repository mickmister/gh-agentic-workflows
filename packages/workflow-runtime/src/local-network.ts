import { z } from 'zod';
import { repository } from '../../workflow-tools/src/contracts.ts';

/** Existing secret reference only. Token supplied by parent must already be
 * repository/branch restricted; this declaration is not provider IAM proof. */
export const sourceNetwork = z.strictObject({ repository, branch: z.string().min(1), tokenVariable: z.string().regex(/^[A-Z][A-Z0-9_]+$/) });

export function sourceNetworkEnvironment(config: z.infer<typeof sourceNetwork>, source: { repository: string; branch: string }, env: NodeJS.ProcessEnv) {
  if (config.repository !== source.repository || config.branch !== source.branch) throw Error('Network repository/branch grant mismatch');

  const token = env[config.tokenVariable];

  if (!token || /[\r\n\0]/.test(token)) throw Error('Explicit source network credential required');

  // Ephemeral git configuration environment: no token in argv, credential file,
  // URL, worker/check env or logs. Mechanics fixes repo/branch independently.
  return { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: `http.https://github.com/${source.repository}.git.extraHeader`,
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
    GIT_CONFIG_KEY_1: 'credential.helper', GIT_CONFIG_VALUE_1: '' };
}
