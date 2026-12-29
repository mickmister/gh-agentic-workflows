import { mkdir, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';

/** Fixed allowlist, never copy the parent's environment (including NODE_OPTIONS). */
export function childEnvironment(home?: string): NodeJS.ProcessEnv {
  return { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8', TZ: 'UTC',
    ...(home ? { HOME: home, XDG_CONFIG_HOME: join(home, 'config'),
      XDG_DATA_HOME: join(home, 'data'), XDG_CACHE_HOME: join(home, 'cache') } : {}) };
}

export async function isolatedHome(cwd: string, role: string) {
  const base = join(cwd, '.cli-home');

  await mkdir(base, { recursive: true, mode: 0o700 });

  return mkdtemp(join(base, `${role}-`));
}
