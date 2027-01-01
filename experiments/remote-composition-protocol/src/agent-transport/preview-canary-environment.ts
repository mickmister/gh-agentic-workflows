/** Offline startup candidate for the pinned native 1.19.6 parent experiment.
 * No ambient environment, config copies, credentials or dependency installation.
 * The parent must verify native handling of the default-plugin flag; SDK types
 * describe configuration, not native environment-variable implementation. */
export function previewCanaryEnvironment(home: string): NodeJS.ProcessEnv {
  if (!home.startsWith('/')) throw Error('Absolute dedicated role home required');

  return {
    PATH: '/usr/local/bin:/usr/bin:/bin', HOME: home,
    XDG_CONFIG_HOME: `${home}/config`, XDG_DATA_HOME: `${home}/data`,
    XDG_CACHE_HOME: `${home}/cache`, XDG_STATE_HOME: `${home}/state`,
    OPENCODE_DISABLE_AUTOUPDATE: 'true', OPENCODE_DISABLE_MODELS_FETCH: 'true',
    OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true',
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ plugin: [], enabled_providers: [], permission: { '*': 'deny' } }),
  };
}
