# Trusted preview worker provisioning handoff

## Runnable local credential-free component

`preview-provision.ts` exports `provisionPreviewWorkspace(input)`. Supply a
canonical local source repository, immutable full `base`, private host-owned
`runsRoot` (0700), unique run directory name, canonical repository membership,
explicit tools environment, trusted check commands and independent review verifier.
No ambient environment is inherited. The adapter:

1. Exclusively claims `runsRoot/runId` with mkdir; refuses reuse, partial runs,
   symlink ancestors, overlapping source/run paths and nonprivate parents.
2. Makes a **private bare clone with copied objects** (`--no-local`), removes its
   origin, verifies the supplied commit and creates
   `refs/heads/preview-staging/runId` only if absent. A source branch with that
   name is rejected, not reused. No source branch or source Git metadata is edited.
3. Adds a detached worktree at the exact base. The staging destination is not
   checked out. The preview adapter verifies clean state at `prepare` and is bound
   to the provisioned run ID, cwd and immutable base. A different run or coordinated
   clean HEAD/staging movement is rejected and stops the instance, not adopted.
4. Returns `workspace`, secret-free `pin`, and separate implementer/reviewer
   `{cwd,env}` launch descriptions. Both roles share the exact same cwd. Their
   HOME/XDG_CONFIG_HOME/TMPDIR directories and the check home are separate, outside
   the checkout. Roles receive only PATH/LANG/LC_ALL/TZ plus these private paths.
   Checks receive their own explicit environment. Provisioning Git uses a fourth
   private home; subsequent delivery Git uses `/nonexistent-preview-home` with
   global/system Git configuration disabled, as defined in `preview.ts`.
5. Sets private clone-local `user.name=Preview Implementer`,
   `user.email=preview-implementer@localhost`, and `user.useConfigOnly=true`.
   Ordinary `git add` and `git commit` work using exactly the returned implementer
   launch environment, without user-global identity, provider secrets or injected
   author/committer environment fields. This identity is attribution, not approval.

The host calls `workspace.prepare({runId, workspace: result.cwd, task})` and wires
`result.workspace` into native TanStack dependencies. Use role launch descriptions
for the existing native process host; do not serialize environments or role handles
into workflow results/journal. Persist only `pin` if needed. Stable role sessions,
review authority, workflow persistence and interviews remain worker/parent concerns.
No agents are launched by this component. Cleanup and reconciliation of claimed or
uncertain roots are explicit host operations, never automatic retries.

### Dependencies and check process separation

Strict cleanliness includes ignored files. Do not install into the worktree or
symlink node_modules into it. Use host-prepared, immutable tooling/dependencies
outside the checkout, absolute executable/script paths and an explicit trusted
PATH. Module resolution must be designed for the external check harness (for
example an absolute Node harness that reads repository inputs), not assumed to
find modules beside candidate sources. Checks that need an in-tree install are
not qualified by this increment. No installs were performed.

`PreviewHost.checkEnv?` is the small interface addition: explicit check-only
PATH/LANG/LC_ALL/TZ/TMPDIR/HOME/XDG_CONFIG_HOME, distinct from host Git env and role
environments. Existing callers retain their old check environment when omitted.
`PreviewHost.preparationPin?` is a trusted-host-only optional `{runId,base}`
constraint, captured before async execution. The provisioner always supplies it;
standalone existing callers can retain prepare-time discovery. Cwd remains bound
by the existing host configuration. The canonical workflow handoff is unchanged.
The returned informational `pin` cannot alter these internal constraints.
No arbitrary environment extension or provider credential field is introduced.

## Varlock 1.26.0 offline public assessment

Inspected installed package `varlock` version 1.26.0, public `package.json` exports,
`dist/index.d.mts`, and credential-free `proxy --help`, `proxy run --help`,
`proxy env --help`, `proxy start --help` in an empty temporary cwd/HOME. No schema,
vault, native agent configuration or session was read. No proxy, network request,
cloud operation or model was started. Initial help invocation used a nonexistent
`/usr/bin/node` (exit 127); retry with installed `/usr/local/bin/node` passed.

Public CLI findings:

- `proxy run --new -- <command>` starts a separate placeholder-based workflow;
  default run may attach to an existing directory session, so parent must control
  session identity and avoid accidental attachment. `--path` selects trusted
  schema entry points. Never take schemas/policy from worker edits.
- `proxy env --full --format json` is documented to emit non-secret real values,
  secret placeholders and wiring. This is a **future trusted-host input**, not a
  safe journal payload. Do not call it in a worker or dump it into evidence.
- `--inject all|vars|blob`, CA/certificate paths, proxy URL and redaction switches
  exist. Redaction is not access isolation. Proxy tokens and CA private keys stay
  on the trusted side; no command-line tokens, logs or journal exposure.
- `--sandbox` is opt-in: bare mode uses macOS sandbox-exec; Docker/Podman modes use
  containers/internal networking. Linux plain `proxy run` alone does not establish
  filesystem or egress isolation. This lane neither uses nor qualifies Docker.
- Headless one-shot proxy run defaults reload off; manual/disabled reload should
  be chosen explicitly by a future host. Provider endpoint/header policy and
  approvals must be configured and independently reviewed before credential use.

TypeScript public root exports include `load(): Promise<void>`, redaction helpers
and `getBuildTimeReplacements`; declarations expose graph loading under `internal`.
There is **no public typed proxy lifecycle API in the root exports inspected**.
Do not build an integration against `internal`, auto-load real schemas, or invent
a custom proxy. A future trusted TypeScript supervisor should use the public CLI
via native spawn with explicit env/cwd, manage lifecycle outside the journal, and
validate provider-specific placeholder/wiring fields before passing any to roles.
This provisioner intentionally rejects proxy and credential env keys today, so
that credential gate stays closed pending a separately reviewed interface.

### Provider/isolation qualification gates

Headless Claude OAuth is **not proven supported** by CLI examples naming `claude`.
Confirm the actual headless client's auth mode, refresh handling, proxy/CA support,
header substitution and provider terms without exposing its auth store to workers.
Do not copy a real HOME or OAuth payload into these private role homes. OpenCode
support is likewise unqualified: establish its provider configuration path,
proxy/CA handling and placeholder semantics per provider. No live tests were run.

External container/OS enforcement must deny access to source Git metadata, other
role homes, host schemas, broker credentials, CA keys, sockets and unrelated files;
restrict egress to the approved broker and prevent direct bypass. Separate env
maps or 0700 homes owned by the **same UID** do not do this. The private clone's Git
store remains writable to this local process; trusted-host exclusivity is still
required against concurrent/ref tampering. Copying a source object database is
not sanitization: use only host-approved credential-free repositories/commits.
No claim of live sandboxing, secure provider integration or credential provisioning
is made from environment tests.

## Focused qualification

From `experiments/remote-composition-protocol`, separately:

```sh
./node_modules/.bin/tsc --noEmit
./node_modules/.bin/tsx --test src/task-workspace/preview.test.ts src/task-workspace/preview-provision.test.ts
```

Disposable real repositories prove source product refs/files remain unchanged,
staging delivery works, roots are not reused, preexisting staging refs are refused,
ignored artifacts fail cleanliness, external check scripts work, and genuine Node
children receive only allowlisted env keys with separate private homes. Synthetic
parent credential placeholders do not enter role/check children or the returned
pin. Delivery tests commit with exactly the returned implementer launch options,
without fixture identity overrides. Regressions reject run/cwd mismatches and
coordinated HEAD/staging drift, verify stopped-instance behavior, and prove the
source product branch remains unchanged. These are environment/provisioning tests,
not live sandbox/provider tests.
Main delivery is independent of later role interviews. Historical paths remain.
