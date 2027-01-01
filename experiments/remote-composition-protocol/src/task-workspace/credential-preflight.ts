import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

/** Fixed synthetic subprocess control, NOT a native Claude Bash qualification.
 * Never inherits process.env, launches a CLI/model, reads auth, or accepts a token.
 */
export function syntheticCredentialPreflight() {
  const canary = `synthetic-${randomUUID()}`;
  const env = { PATH: '/usr/bin:/bin', HOME: '/nonexistent', CLAUDE_CODE_OAUTH_TOKEN: canary };
  const probe = 'test -n "${CLAUDE_CODE_OAUTH_TOKEN-}"';

  const run = (filtered: boolean) => {
    try {
      execFileSync(filtered ? '/usr/bin/env' : '/bin/sh', filtered
        ? ['-u', 'CLAUDE_CODE_OAUTH_TOKEN', '/bin/sh', '-c', probe]
        : ['-c', probe], { env, stdio: ['ignore', 'pipe', 'pipe'] });

      return true;
    } catch (error) {
      if ((error as { status?: number }).status === 1) return false;

      throw Error('Synthetic preflight unavailable');
    }
  };

  return { inheritedCanaryPresent: run(false), filteredCanaryAbsent: !run(true), nativeCliBashQualified: false };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    assert.equal(process.env.TASK_WORKSPACE_PARENT_LIVE, 'disposable-linux-docker');
    assert.equal(process.platform, 'linux');
    console.log(JSON.stringify(syntheticCredentialPreflight()));
  } catch {
    console.log(JSON.stringify({ preflightFailed: true, nativeCliBashQualified: false }));
    process.exitCode = 1;
  }
}
