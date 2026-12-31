# Varlock 1.26 offline placeholder and HTTPS substitution compatibility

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

## Owned HTTPS receiver extension

`probePreviewVarlock(cli, 'substitution')` additionally uses the public rule syntax
verified by the parent at <https://varlock.dev/guides/proxy/rules/> (no external
fetch during this experiment):

```dotenv
# @proxyConfig={egress="strict"}
# ---

# @sensitive
# @proxy(domain="127.0.0.1", path="/preview", method=[POST], substituteIn=["header:authorization"])
PREVIEW_SYNTHETIC_SECRET=synthetic-fixture-value-not-auth
```

Before any request, installed `proxy rules` must show strict egress, exactly one
rule for `127.0.0.1 /preview [POST]`, and the synthetic item as its injection target.
The CLI summary does not display `substituteIn`: the initial overly strict display
gate stopped without sending a request. The adjusted gate verifies all displayed
fields; the owned receiver supplies the independent behavioral proof of the
explicit header rule. Both attempts remain in private evidence.

The extension generates a one-day, disposable self-signed IP-SAN certificate with
installed OpenSSL. The HTTPS receiver binds `127.0.0.1:0`. Only the Varlock process
receives that certificate through `NODE_EXTRA_CA_CERTS`; the client trusts the
disposable Varlock CA explicitly in its TLS options. Verification stays enabled
on both TLS legs. A plain Node client makes HTTP CONNECT to the loopback Varlock
listener, then POSTs through verified TLS to the literal loopback receiver port.
It is a client, not a custom proxy; there are no DNS destinations or redirects.

Observed: child still received a placeholder, receiver compared Authorization to
`Bearer <synthetic value>` and returned true, and method/path matched. Only boolean
receiver evidence is returned; no request headers are logged. CLI reported
`req=1 matched=1 blocked=0`, exit 0. The original placeholder-only test remains
unchanged and continues to verify zero requests.

This positive scoped rule test does not prove all denial cases or prevent direct
network bypass. There is no claim of sandboxing, live Claude OAuth/OpenCode compatibility,
provider support, restricted egress, real credentials or production readiness.
A plain child is deliberately used instead of any agent binary.

For the separate parent-only pinned Claude headless Messages fixture and its
mandatory network-none container prerequisites, see
[preview-varlock-messages-README.md](preview-varlock-messages-README.md). Native
execution is not part of the ordinary probe tests and has not been observed here.

## Safety and lifecycle

- Exact package metadata must identify installed `varlock` 1.26.0. CLI path is an
  explicit absolute `.../varlock/bin/cli.js`, never npx/install/PATH discovery.
- Fresh disposable cwd, HOME, XDG config/cache/data, TMPDIR and CA output directory;
  explicit PATH/LANG only otherwise. No ambient process environment is forwarded.
- Explicit schema path with one literal synthetic sensitive value and one public
  label. No imports, exec resolvers, plugins, vaults, real auth or repository schema.
- No `--expose`, remote broker, persistent CA, system trust installation, Docker,
  container, agent, external connection or verification bypass. The substitution
  mode makes one owned loopback HTTPS request; placeholder mode makes none.
  Public default loopback listener is used only for the one-shot CLI session.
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
ambient synthetic field exclusion, zero requests in original mode, and disposable
directory cleanup. The additional real CLI test verifies strict effective policy,
TLS substitution at the owned receiver and absence of raw synthetic values in CLI
output. These are behavioral tests, not a mirrored placeholder implementation.
For raw observations, call `probePreviewVarlock` through installed tsx and redirect
its result to the assigned private evidence directory, not a public artifact.
