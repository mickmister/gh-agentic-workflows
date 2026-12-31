# Varlock 1.26 offline placeholder compatibility

## Focused result and runnable probe

`preview-varlock.ts` exports `probePreviewVarlock(absoluteInstalledCli)` for the
trusted host's **offline compatibility experiment only**. It is not wired into
production, does not open the real-credential gate, and is not a proxy replacement.
It invokes installed Varlock's public CLI; no private API/import is used.

The observed installed 1.26.0 behavior:

- `proxy rules --path <disposable-schema>` completed with exit 0. It reported
  permissive egress, zero rules, and a sensitive placeholder without a routing rule.
- `proxy run --new --no-allow-reload --path <schema> --cert-dir <temporary-dir>
  --inject vars -- <absolute-node> <plain-child>` completed with exit 0.
- The genuine child received a nonempty secret field **different from the supplied
  synthetic value**, and the public label unchanged. It wrote boolean proof only;
  no placeholder, provider credential or environment dump is retained by the child.
- CLI summary reported `req=0 matched=0 blocked=0`: no receiver request was made.

The initial synthetic probe omitted `@public` on its label. Installed Varlock
correctly treated that label as sensitive by default, so the label-equality check
failed; the probe recorded `blocked`, not a fabricated pass. Adding public-package
supported `@public` to this nonsecret fixture label established the result above.
Both attempts and public help outputs are retained in private evidence.

## Boundaries and blocker for receiver substitution

Receiver substitution is explicitly **not attempted / not qualified**. The public
installed CLI help and package README/SKILL inspected do not document a complete
loopback-only HTTP destination/header routing policy. `proxy rules` suggests
`@proxy(domain=...)` but that hint does not establish local-address handling,
header placement, permitted protocols, request authorization or egress denial.
The effective no-rule configuration is permissive. We do not guess policy syntax,
reach external providers, inspect bundled private implementation, or add a custom
proxy to make this pass. Parent needs documented public loopback routing semantics
and an approved restricted configuration before extending to a local receiver.

Placeholder delivery alone does not prove substitution or prevent direct network
bypass. There is no claim of sandboxing, live Claude OAuth/OpenCode compatibility,
provider support, restricted egress, real credentials or production readiness.
A plain child is deliberately used instead of any agent binary.

## Safety and lifecycle

- Exact package metadata must identify installed `varlock` 1.26.0. CLI path is an
  explicit absolute `.../varlock/bin/cli.js`, never npx/install/PATH discovery.
- Fresh disposable cwd, HOME, XDG config/cache/data, TMPDIR and CA output directory;
  explicit PATH/LANG only otherwise. No ambient process environment is forwarded.
- Explicit schema path with one literal synthetic sensitive value and one public
  label. No imports, exec resolvers, plugins, vaults, real auth or repository schema.
- No `--expose`, remote broker, persistent CA, system trust installation, Docker,
  container, agent, or HTTP request. Public default loopback listener is used only
  for the one-shot CLI session, and no custom proxy is implemented.
- Child writes only proof booleans outside the fixture. Temporary schema, generated
  synthetic session state and CA files are removed after the command. No native
  agent configuration/session payload is read. CLI text observations remain
  private evidence, never workflow journal payloads or hosted artifacts.
- A 20-second process-group termination timer is experiment supervision only, not
  a product runtime limit. No retries or speculative credential-enabled fallback.

## Run with installed tools, separately

From `experiments/remote-composition-protocol`:

```sh
./node_modules/.bin/tsc --noEmit
PREVIEW_VARLOCK_CLI=/absolute/installed/varlock/bin/cli.js \
  ./node_modules/.bin/tsx --test src/task-workspace/preview-varlock.test.ts
```

No installs or package scripts. Without explicit CLI selection, the integration
test reports a skip rather than claiming compatibility. The focused run for this
increment supplied the installed CLI and must show zero skips. Tests exercise
actual public CLI behavior, proof of non-raw delivery, public-label preservation,
ambient synthetic field exclusion, zero requests, and disposable-directory cleanup.
They do not mirror an invented placeholder implementation or assert substitution.
For raw observations, call `probePreviewVarlock` through installed tsx and redirect
its result to the assigned private evidence directory, not a public artifact.
