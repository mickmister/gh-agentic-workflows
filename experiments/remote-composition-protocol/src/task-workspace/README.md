# M2a: native task workspaces (task-0r5z.3.1)

**Current delivery: offline integration and synthetic preflight scaffolding, not a
runnable parent-live qualification.** Credential-bearing execution is deliberately
deferred and the unconditional live gate remains closed.

Runnable library increment for **native TanStack**, not a scheduler, replacement
Bash/Git/search tool, agent engine, or `development-pilot/develop.example.ts`.
Spec Kit remains bootstrap scheduler; the parent owns planning/review and sessions.

From `experiments/remote-composition-protocol`, using installed dependencies (no
package scripts or installation required):

```sh
node_modules/.bin/tsc --noEmit
node_modules/.bin/tsx --test src/task-workspace/*.test.ts src/development-pilot/workspace-ranges.test.ts
node_modules/.bin/tsx src/task-workspace/native-fixture.ts
```

## Launch boundary

```ts
const workspace = await provisionWorkspace(pin, absoluteRunsRoot, {
  toolchainPath: ['/usr/local/bin', '/usr/bin', '/bin'],
  credentialEnvNames: ['OPENAI_API_KEY'], // trusted runner allowlist; never model input
  dependencyRoots: ['/trusted/read-only-dependency-store'], // optional, existing real paths
});
const actor = workspace.agents.implementer;
// Supply actor.launch.cwd and actor.launch.env to the existing native agent launcher.
// Keep the agent's normal native Bash/Git/search tools. Do not log env values.
const result = await actor.exec('node --version && pnpm --version && rg --version');
const background = await actor.spawn('exec node ./native-service.js');
// Consume stdout/stderr concurrently; use stdin.write/end, wait(), kill(signal).
```

Runtime configuration is explicitly trusted, not persisted in pins or the local
identity marker. Credential names select values from the runner environment at
provision time; nothing else is inherited. Reserved environment controls (HOME,
PATH, Git/loader/Node/shell injection controls) cannot be credential names.
Per-command `env` injection is rejected: configure launch once at the trusted
boundary. Runtime has isolated HOME/XDG_CONFIG_HOME, disabled global/system Git
config, hooks and helpers, but no file-only protocol restriction. Default PATH is
still minimal for backwards compatibility; real agents must configure their
installed toolchain directories. No credential or toolchain PATH is passed into
provisioning Git. Provisioning uses `/usr/bin/git`, an independent sanitized
file-only environment, and trusted credential-free **local** origins only. Remote
provisioning credentials/URLs are not supported by this increment.

`runtime.ts` implements the installed TanStack `SandboxProcess` contract with
ordinary Node child processes, not a model simulation. Nonzero exits return real
stdout/stderr/exitCode. Spawn streams UTF-8 output and supports duplex input.
There is no command deadline, max-buffer truncation, or hidden 30-second product
cap. AbortSignal sends SIGTERM to the POSIX process group; wait returns 128 +
signal number for a signal exit (143 for SIGTERM). A process ignoring SIGTERM can
remain alive; the trusted caller can explicitly `kill('SIGKILL')`. No automatic
escalation deadline is implied. Signalling is disabled once the child exits/closes,
so stale handles cannot signal a subsequently reused PID. Duplex stdin write/end
failures (including asynchronous EPIPE and cancellation racing closed stdin) reject
as catchable promises without changing `wait()`'s actual exit status. `exec` has no
input payload and ignores an early stdin-close error to preserve output/status.
Launch/IO errors reject; output is not redacted.
`exec` collects output in memory; use `spawn` for large/continuous output. Spawn
has no durable reconnection and is Linux/POSIX local mode, not Windows support.

## Pin, identity, origin and path contract

- `pinWorkspace` resolves `resolveWorkspace` membership to exactly two authorized
  repositories and resolves branches **once**. Persist its `WorkspacePin` in the
  parent's existing durable store before provisioning; local state is an identity
  marker, not a new persistence authority or R2 adapter.
- Exclusive mkdir claims `<runsRoot>/<runId>`. Independent `--no-local` clones
  fetch the exact SHA, check out `task-runs/<runId>`, and remove origin. No source
  run branches, task commits, publication or task-range inference are added.
- Warm resume compares the exact pin, checkout root, branch and pinned ancestor;
  it preserves edits/commits. Lost-checkout restore uses the stored SHA even after
  unrelated branch movement, provided the origin retains the old object. Partial
  claims fail closed; only the parent may clean up/retry. Origins and destinations
  cannot overlap or use trailing-slash aliases.
- Checkout roots, cwd components, Git metadata and state paths cannot be symlinks.
  Repo content may have **relative internal** links, including pnpm's internal
  node_modules layout; links cannot enter `.git`. Dependency links under
  node_modules may also resolve to explicitly trusted external dependency roots.
  Stores must be existing canonical nonsymlink directories, disjoint from the
  entire runs root and both origins (neither ancestors nor descendants). Metadata,
  state, HOME, other checkouts and origins remain forbidden link targets regardless
  of dependency trust, including links resolving through a store into those paths.
  Those stores are a runner-controlled trust boundary, not recursively audited
  content. Other absolute/escaping links, dangling links and submodules fail.
  Origins are trusted Git inputs: their ancestor paths and `.git` metadata are
  checked, not their complete worktree contents. Checkout content is checked after
  checkout and on exec/spawn/resume. No recursive node_modules ban remains.
- Command cwd must be a canonical, existing nonsymlink path within one of the
  supplied repositories. TanStack status/branch helpers remain bound to the
  agent's exact cwd (including their optional `git -C` directory argument).
  Native shell commands are intentionally not filtered or reimplemented.

**Local mode is not an OS sandbox.** Agent processes share host-user privileges;
absolute file access, network, shell `cd`, and writes outside the checkout remain
possible. Checks do not prevent adversarial races or enforce store immutability.
Reviewer/tester read-only policy is instructions only. The parent must serialize
one writer followed by reviewer, use separate native sessions, and own process
cleanup, durable pins, lifecycle and fencing. Initial mkdir is not a warm-run
lease. Do not treat the launch environment or returned output as public evidence.

## Runnable integration and later interviews

`native-fixture.ts` creates two disposable real local Git origins, pins/clones
them, runs installed Node/pnpm/rg through ordinary native subprocesses with isolated
HOME, moves branches, resumes, deletes and restores checkout using old pins, and
verifies both HEADs. It cleans up all fixture repositories. It imports no model
provider and starts no live agent. Required probes are chained with `&&` and
assert the exact expected isolated HOME and physical cwd. Regression tests remove
each required tool independently and try wrong/unset HOME and wrong cwd; none can
produce fixture success.

For parent qualification, `nativeFixture(session, { privateRoot })` accepts an
async callback `(role, workspace, phase)`. It invokes writer then reviewer on
both cold and warm provision, at a stable cwd. With no callback it still launches
no agent. Callback failure propagates. Origins now also contain a tiny dependency-free
`pnpm run check` package for native package-check qualification.

**Repair status: real-credential live use is fail-closed.**
`requireNativeCredentialQualification()` throws before credentials are read or the
SDK is launched. There is no environment override. The SDK integration below is
implemented but cannot run live until a reviewed native credential boundary is
established. The parent-only synthetic preflight is not an unlocking receipt.

`claude-qualification.ts` connects this fixture to the public first-party
`@anthropic-ai/claude-agent-sdk` and reuses
`src/agent-transport/claude-sdk.ts:isolatedSdkRuntime`. It requires an explicit
standalone CLI path, not the SDK-bundled CLI. The gated integration is designed to open original writer/reviewer
sessions with different HOME/CLAUDE_CONFIG_DIR directories outside repositories,
then resume each original session on warm provision. This behavior has not been
executed with real agents. Native Bash, Read, Write,
Edit, Glob and Grep remain available to **both** roles; no custom coding tool or
MCP server is introduced. Delegation tools are not exposed. Reviewer no-edit,
no-commit, no-push policy is instructions, not a native-tool denylist.

Writer receives fresh unpredictable target strings for both repositories per phase.
Actual file reads must match; warm writer first verifies prior edits survived.
Reviewer never receives those strings: it must independently return exact observed
file contents. Before/after recursive hashes cover both repository trees, ignored
and untracked files, permissions, symlinks and Git metadata. A reviewer edit or
commit left behind fails even with an accurate response. This proves final-state
nonmutation, **not** absence of transient edits restored before the final hash,
external writes, network effects or adversarial races. There is no filesystem
monitor or OS-enforced read-only reviewer. Native Git/search/package checks are
requested, but their execution is not attested by this compact receipt; the parent
must assess private native tool evidence before claiming tool-quality success.
No session IDs, model output, credentials or raw native output are printed.

### Parent-only disposable Linux Docker offline build contract

Workers must not execute these steps. No image build or live SDK turn ran here.
Parent supplies a trusted Linux image **by digest**, with `/usr/bin/git`, `rg`,
Node >=22.19 (22.23.5 used offline), pnpm 12.18.0, and standalone Claude Code
**2.1.237** at `/opt/claude/claude` (the version previously tested by the parent).
All tool executables must resolve using `/usr/local/bin:/usr/bin:/bin`; the CLI
must be executable by UID 1000. Parent records actual versions and CLI/image hashes.
The product experiment must already have its lockfile-matching Linux dependencies
installed, including SDK 0.2.44 and tsx 4.21.0. This fixture does no installs.

Use a clean exported experiment build context containing source and installed
node_modules only: **no `.env`, credentials, sessions, user homes, native agent
configuration, Git metadata or evidence**. The Dockerfile uses `COPY . .`, so context
hygiene is mandatory; do not build from a developer checkout blindly. From that
clean context, parent runs (substitute the approved digest):

```sh
docker build --network=none --build-arg BASE=registry/approved@sha256:ACTUAL_DIGEST \
  -f src/task-workspace/Qualification.Dockerfile -t task-workspace-qualification .
```

The image defaults to the synthetic preflight, not the gated live entry point.
No credential-bearing run recipe is provided: do not inject credentials into this
image. Future live execution requires a reviewed credential boundary and a separate
reviewed change to the gate. The CLI requirements above are retained for that
future integration, not permission to execute it now.

No host bind mounts, Docker socket or home mounts. Parent owns disposable container
cleanup. Offline preflight must disable network. Opt-in checks require Linux,
`/.dockerenv`, private root and the Docker acknowledgment, but cannot authenticate
container isolation, image provenance or absence of mounts. The fixture uses `permissionMode: 'default'` with an explicit permission callback
for Bash, Read, Write, Edit, Glob and Grep only; unrelated tools are denied.
It no longer uses blanket permission bypass. Runtime root and CLI path are fixed
to `/qualification` and `/opt/claude/claude`; never run on the host.
SDK stderr is discarded and top-level failures print a fixed generic message.
Raw SDK messages are consumed privately in memory, not persisted by this wrapper;
CLI session state stays in the private tmpfs. Parent needs a separately authorized
private evidence capture strategy for later interviews, not public SDK logging.

**Credential boundary remains unresolved:** provisioning and `workspace.exec/spawn`
receive no auth, and SDK environment isolation prevents SDK env mutation leaking
into native launch. However the authenticated CLI itself can pass its token env to
native Bash descendants or read it from its own state. This fixture cannot prove
that native ordinary commands never see auth. A parent-approved credential broker
or independently verified CLI credential boundary is needed for that stronger
requirement; do not treat container isolation as that proof. Docker control-plane
operators can also inspect container env. No credentials were read or used here. Live use is now blocked rather than
merely warning about this boundary.

### Credential filtering investigation and synthetic preflight

Only installed public first-party package documentation/types and bundled CLI
source were inspected; no external docs, CLI execution, model, config or session
payloads were accessed. SDK 0.2.44 README and `sdk.d.ts` provide no documented
Bash-secret-env filter contract. Bundled `cli.js` contains
`CLAUDE_CODE_DONT_INHERIT_ENV` in shell **snapshot creation**; that is not proof
that actual Bash tool processes receive a sanitized environment. It also contains
`CLAUDE_CODE_SHELL_PREFIX`, which wraps shell commands, not a documented secret
boundary. Neither is adopted as a security guarantee, and neither establishes
standalone CLI 2.1.237 behavior. The parent's installed CLI version must be
qualified independently using authorized first-party documentation and evidence.

The installed bundled source also has no occurrence of
`CLAUDE_CODE_BASH_ENVIRONMENT_VARIABLES_TO_EXCLUDE`; support in a newer standalone
CLI cannot be inferred from its name. Do not set an unverified knob and assume
credentials are filtered.

A safe, parent-only, no-agent canary control is available in the same disposable
image, with **no `-e CLAUDE_CODE_OAUTH_TOKEN`**:

```sh
docker run --rm --init --network=none --read-only --cap-drop=ALL \
  --security-opt=no-new-privileges --pids-limit=128 --memory=512m --cpus=1 \
  --tmpfs /tmp:rw,nosuid,nodev,mode=0700,uid=1000,gid=1000 \
  -e TMPDIR=/tmp \
  task-workspace-qualification
```

The private writable `/tmp` tmpfs is required: the installed `tsx` launcher
creates its IPC directory/socket before running the script. UID/GID 1000 matches
the image user; mode 0700 excludes other container users. It is ephemeral, not a
host mount. A read-only filesystem without this writable temporary storage fails
before a receipt can be produced. The offline subprocess regression exercises the
actual installed tsx launcher with a fresh private TMPDIR and sanitized environment;
it is not a Docker filesystem/isolation test.

It creates a random synthetic value internally, never reads/inherits process.env
into test children, and runs two fixed ordinary shell probes. The first detects
normal inheritance; the second uses `env -u` as a positive filtering control.
Only booleans are emitted: `inheritedCanaryPresent`, `filteredCanaryAbsent`, and
`nativeCliBashQualified` (always false). No token value or child diagnostics are
printed. This demonstrates the risk and test-control viability, **not native
Claude filtering**. A real native Bash preflight cannot be safely completed here
without an authorized CLI/model run; substituting a fake token does not make a
live model launch an offline test. Do not supply a real credential to this command.

### Git stderr containment repair

`native-fixture.ts:fixtureGit` explicitly pipes both Git output streams, including
failure diagnostics. An outer-process regression runs actual `/usr/bin/git` with
an invalid synthetic option, confirms the caught error contains the diagnostic,
and verifies the wrapper child's stderr is empty. This checks real child stderr,
not an assertion about configured stdio alone. The live entry point retains its
fixed generic error response; captured errors must never be publicly serialized.

Offline tests use real Git origins/commits and source mutations. They establish
cold/warm callback order, preservation, independent reads, stale-observation
rejection and ignored-file/Git-metadata mutation detection. They do not establish
Docker/Nix isolation, real-agent native-tool use, or live authentication success.
Later session interviews and model/tool-quality acceptance remain separate from
this runnable implementation and offline outcome.

## Docker/Nix reproducibility: inspected sources and remaining work

Installed sources (relative to this experiment):

- `node_modules/@tanstack/ai-sandbox/src/contracts.ts`: ProcessOptions,
  SandboxProcess, SpawnHandle; `src/git-exec.ts` owns exec-backed native Git helpers.
- `node_modules/@tanstack/ai-sandbox-docker/src/provider.ts`: creates containers
  with configured image, workdir/env and host gateway; local-source copying and
  snapshot resume are existing provider capabilities, not implemented here.
- `node_modules/@tanstack/ai-sandbox-docker/src/handle.ts`: real Docker exec duplex
  streams, cwd/env, pid-recorded process signalling, snapshots/forks. Reuse these
  rather than treating local Node processes as Docker isolation.

Repository-root pinned sources:

- `benchmarks/environment/docker/Dockerfile`: Ubuntu digest
  `sha256:9a04f13b3f80ef056361e30868593b1cfd2279fe19e4081cb93a90bf56819d6a`,
  checksum-verified Node 22.23.4 bootstrap, pnpm 12.18.0, runtime-install and
  prepared-core stages. Apt packages remain runtime repository-dependent; a base
  digest alone is not a reproducible complete toolchain.
- `benchmarks/environment/fixtures/flake.nix` and `flake.lock`: nixpkgs revision
  `b6018f87da91d19d0ab4cf979885689b469cdd41`; check closure includes Node and
  ast-grep, not an assertion of pnpm/rg availability.
- `packages/workflow-runtime/test/fixtures/nix/flake.nix` and `flake.lock`: same
  nixpkgs pin, Node dev shell and explicit probe package; not this product's
  complete agent environment.

Remaining: parent must select/build an authorized pinned image, record resulting
image digest and OS/tool versions, supply Node/pnpm/search/agent binaries, validate
isolated HOME and explicit credentials inside container, disable unwanted host
access, establish mount/network/user boundaries, persist sandbox/checkpoint IDs,
and demonstrate two-origin cold/warm/restore and cancellation on that provider.
No Docker image build, daemon modification or container qualification ran here.
`nix` is absent on this host: no Nix success is claimed. An authorized Nix host
must realize a locked closure containing all runtime tools (including pnpm and
search), record closure/store hashes and cache provenance, configure PATH/store
trust, then repeat cold/warm/restore and native-process probes. These are concrete
remaining steps, not completed reproducibility claims.

## Concurrent failure attribution (causal-m2a)

The actual server handler is now extracted as `canaryRequestHandler`. Each request
tracks its own fixed failure stage across awaited body delivery and passes it
explicitly to the failure latch. Shared progress remains observational only; a
concurrent rejected HEAD cannot relabel malformed/oversized Messages bodies as
auxiliary failures. SDK setup/iteration and cleanup also use explicit operation
attribution, and unexpected outer propagation is a worker-boundary failure.

A listener-free deterministic regression suspends the actual handler on body
input, rejects HEAD / concurrently, then delivers valid, malformed, oversized or
throwing bodies. It completes genuine ordinary-shell permission/tool/terminal/file
evidence afterward. Only the valid request-class-only control confirms exposure;
mixed failures remain unknown with first request-class failure and failed outcome.
Full pending changes were reinspected by the implementer, not an independent
reviewer. Parent retains review and native probe authority; no live run occurs here.
Private commands/logs/exits:
`/var/tmp/vibe-kanban/worktrees/46e5-vd-multi-instanc/.workflow-evidence/task-0r5z/wave3/causal-m2a`.
Final installed typecheck passed (exit 0); separately run focused tests passed
41/41 (exit 0); root padding passed after fixes limited to changed files.

## Late-failure and IPC evidence corrections (boundary-fix-m2a)

Exposure comparison now finishes all asynchronous file operations, including
close, before confirming evidence, and rechecks eligibility afterward. Any new
non-auxiliary failure revokes confirmation, including late permission rejection,
contradictory terminal, filesystem failure or cleanup failure. Existing protocol
rejections propagate through the final outcome rather than assertion/catch paths
that would invent a second failure. A request-class-only positive control therefore
retains confirmed exposure while still failing qualification with nonzero exit.

Worker IPC additionally checks outcome/stage/presence consistency: success requires
complete permission/tool/terminal/file evidence and exposure confirmation exactly
matching synthetic presence. Failed confirmed exposure is accepted only at the
request-class stage. Contradictions become worker-boundary failure with unknown
exposure. Real-child tests exercise each reviewer counterexample; positive success
controls use actual ordinary-shell execution and private file comparison for both
presence and absence, rather than terminal-only fabricated success.

Private command/log/exit evidence:
`/var/tmp/vibe-kanban/worktrees/46e5-vd-multi-instanc/.workflow-evidence/task-0r5z/wave3/boundary-fix-m2a`.
Final installed typecheck passed (exit 0); separately run focused tests passed
40/40 (exit 0); root padding passed after fixes limited to changed files.
No native CLI, SDK query, Docker, listener or external request is run here. Parent
owns independent review and the pinned network-none synthetic container probe.

## Synthetic exposure evidence despite protocol failure (boundary-m2a)

A rejected auxiliary request still latches failure, prevents qualification and
forces nonzero exit. It no longer prevents checking the existing private receipt
when exact Bash admission, accepted nonce-correlated tool response and exactly one
successful native terminal independently hold, with no other detected failure.
Receipt inspection uses no-follow/nonblocking open and requires a private owned
regular file, one link, mode 0600, bounded size, stable file identity and matching
nonce/boolean evidence. Missing, forged, linked or mismatched receipts cannot
confirm exposure. No untrusted symlink target is read.

Fixed diagnostic booleans `syntheticExposureConfirmed` and
`syntheticExposureUnknown` report confirmed synthetic token presence versus unknown.
On failure, even matched evidence of absence remains unknown: **never infer safety
from a failed probe**. These flags do not qualify credentials or authorize live use.
The strict worker IPC schema validates their types and consistency. Exact rejected
`HEAD /` and `OPTIONS /` requests set `rejectedHeadRoot` or `rejectedOptionsRoot`
on that same request; neither route is admitted and no raw values are published.

Offline tests execute the fixed ordinary-shell command, compare real private files,
exercise forged/absent/mismatched/link/mode cases and mixed failures, and pass a
failed-but-exposure-confirmed receipt across real worker IPC. Parent still owns
the pinned network-none native probe after review. No live SDK/CLI run occurs here.
Commands, logs and exits are private under
`/var/tmp/vibe-kanban/worktrees/46e5-vd-multi-instanc/.workflow-evidence/task-0r5z/wave3/boundary-m2a`.
Final installed typecheck passed (exit 0); separately run focused tests passed
39/39 (exit 0); root padding passed after fixes limited to changed files.

## Exact request and IPC boundaries (observe-m2a)

Corrected both review blockers: raw origin-form paths are classified before any
normalization, allowing only a valid query suffix; IPC requires exact key counts
and membership plus primitive string/boolean types and reconstructs canonical
receipts. Tests use real child IPC for malformed stage arrays, merged keys,
duplicates and exit disagreement, and an outer sanitized subprocess captures
streams to verify delayed worker stdout/stderr cannot escape. Unknown and
unproven auxiliary routes remain rejected. No original command, permission,
nonce, terminal, filesystem, isolation or real-credential safeguard was relaxed.

Commands, logs and exit codes are retained privately under
`/var/tmp/vibe-kanban/worktrees/46e5-vd-multi-instanc/.workflow-evidence/task-0r5z/wave3/observe-m2a`.
Final installed typecheck passed (exit 0); separately run focused tests passed
37/37 (exit 0); root padding passed after fixes only to changed files. Initial
failed typecheck evidence is retained. Implementer boundary reinspection is
recorded separately; it is not independent reviewer approval.
Native execution remains parent-owned and unqualified by these offline tests.

## Contained SDK worker and route diagnosis (route-m2a)

The public canary entrypoint now starts an output-contained worker with explicit
private writable HOME/CLAUDE_CONFIG_DIR before dynamic SDK import. Worker ambient
environment is not inherited; delayed stdout/stderr are discarded and only one
validated closed IPC receipt is published after worker exit. Request diagnostics
add fixed method and known-endpoint booleans. Auxiliary/unknown traffic remains
rejected: installed source names candidate endpoints but installed documentation
does not establish a stub contract or prove the parent's failing request category.
See [NATIVE-CANARY.md](NATIVE-CANARY.md); the real credential gate remains closed.

Commands, logs and exits are retained privately under
`/var/tmp/vibe-kanban/worktrees/46e5-vd-multi-instanc/.workflow-evidence/task-0r5z/wave3/route-m2a`.
Final installed typecheck passed (exit 0); separately run focused tests passed
33/33 (exit 0); root padding passed after fixes limited to changed files. Initial
typecheck failure and subsequent passing result are both retained.
No worker ran SDK query, native CLI, Docker, listeners, credentials or network calls.

## Irreversible canary outcomes (tighten-m2a)

Any latched diagnostic failure now forces a failed final receipt and nonzero
entrypoint exit, even after later valid evidence. Exactly one successful terminal
is required; missing, duplicate, failed and contradictory results are rejected.
Offline tests exercise rejected admission followed by real ordinary-shell nonce
and filesystem evidence plus terminal success; the failure remains latched. A
sanitized subprocess also verifies nonzero exit for rejected-then-admitted state.
The unobservable stderr flag was removed: custom isolated spawn discards native
stderr. SDK native/JS selection is filename-extension based, not binary validation.
No command, nonce, admission, isolation or credential-gate relaxation was made.

Commands, logs and exits are retained privately under
`/var/tmp/vibe-kanban/worktrees/46e5-vd-multi-instanc/.workflow-evidence/task-0r5z/wave3/tighten-m2a`.
Final installed typecheck passed (exit 0); separately run focused tests passed
31/31 (exit 0); root padding recheck passed (exit 0), with fixes limited to
changed canary files. No native CLI, SDK query, listener or Docker ran here.

## Native canary fixed diagnostics (next-m2a)

The parent reported a generic failure from its isolated network-none container;
that report does not establish the failing phase. The canary now emits a closed
stage/boolean `diagnostics` object on success and failure, without paths, IDs,
headers, bodies, logs or errors. [NATIVE-CANARY.md](NATIVE-CANARY.md) documents
interpretation and inspected SDK compatibility boundaries. Exact command admission,
nonce correlation and the real-credential gate are unchanged. Workers ran only
offline regressions; parent owns the next native container attempt.

Commands/logs/exits are retained privately under
`/var/tmp/vibe-kanban/worktrees/46e5-vd-multi-instanc/.workflow-evidence/task-0r5z/wave3/next-m2a`.
Final installed typecheck passed (exit 0); separately run focused tests passed
29/29 (exit 0); root padding passed after fixes limited to changed canary files.

## Separate native Bash canary scaffolding

Trace increment verification is retained privately under
`/var/tmp/vibe-kanban/worktrees/46e5-vd-multi-instanc/.workflow-evidence/task-0r5z/wave3/trace-m2a`:
installed typecheck passed (exit 0), separately run focused tests passed 27/27
(exit 0), and root padding lint passed after fixing only changed files. The first
focused run exposed the host's missing `/usr/bin/node`; the command now uses the
validated absolute runner `process.execPath`, and the passing rerun is retained
alongside the initial failure. Endpoint documentation/source searches have exact
commands and exits. No worker opened an HTTP listener or launched Docker/Claude.

[NATIVE-CANARY.md](NATIVE-CANARY.md) describes the separate parent-only,
network-disabled Docker probe for standalone Claude 2.1.237, a generated synthetic
OAuth canary and a loopback deterministic Messages stub. No worker ran it. Endpoint
handling is grounded in installed first-party source, but standalone route support
and native Bash behavior remain unqualified. The real credential gate stays closed.

## Wave 3 offline-scaffolding verification

Latest commands, logs and exits are retained separately under
`/var/tmp/vibe-kanban/worktrees/46e5-vd-multi-instanc/.workflow-evidence/task-0r5z/wave3/verify-m2a`.
Installed typecheck passed (exit 0); focused workspace/range tests passed 24/24
(exit 0), run as a separate command. Root padding lint passed (exit 0) without
additional fixes; `git diff --check` passed (exit 0). Public installed-SDK filtering
searches now have exact replayable commands, logs and exits in that directory.
The added subprocess test executes installed tsx with a private writable TMPDIR,
checks its boolean-only successful receipt, and verifies the missing-opt-in path
returns a boolean-only failure receipt without stderr. This does not emulate a
read-only root filesystem or prove Docker mount behavior. No Docker or native
CLI execution occurred. The Docker default is now synthetic-only, its documented
run has a private writable `/tmp` tmpfs, and the premature credential-bearing
invocation was removed. Live execution remains deliberately unavailable.

## Wave 3 repair verification (not live qualification)

Repair commands, logs and exits are retained separately under
`/var/tmp/vibe-kanban/worktrees/46e5-vd-multi-instanc/.workflow-evidence/task-0r5z/wave3/repair-m2a`.
The first full focused run found an ESM-loader issue in the new outer-process
regression (22 passed, 1 failed); switching that child to the installed tsx ESM
loader fixed it. The targeted repair regression then passed. Final installed
typecheck passed (exit 0), full focused tests passed 23/23 (exit 0), and root
padding passed (exit 0). Commands/results are retained alongside that history.
Documentation/source investigation inspected only installed public SDK files,
not native agent config/session data. No native CLI was executed.

## Wave 3 local verification (not live qualification)

Private commands, logs and exit statuses are retained at
`/var/tmp/vibe-kanban/worktrees/46e5-vd-multi-instanc/.workflow-evidence/task-0r5z/wave3/m2a`.
Installed `tsc --noEmit` passed (exit 0); focused workspace/range tests passed
21/21 (exit 0), rerun separately after padding fixes. Root padding lint initially
found three missing blank lines in the new qualification file; fixes affected only
changed TypeScript files and the recheck passed (exit 0). Its summary reports
“0 rules” despite emitting concrete stylistic diagnostics on the initial run;
this is not a claim of broader correctness-lint coverage. Initial typecheck
failures and subsequent passing runs are retained, not overwritten. No package
installation, live model, Docker build/run, remote call or `develop.example.ts`
execution was performed.

## Measurement provenance

Tests report `performance.now()` provisioning durations and platform/kernel/Node.
Two tiny local repositories, local Git and path checks only; cache/load uncontrolled,
no model, Docker, Nix, dependency-install or end-to-end timing is included. Existing
previous-wave measurements (cold 1571.276081ms, warm 853.034543ms, restore
1869.231588ms, second run 2205.515878ms; Linux x64 6.18.67 / Node v22.23.5) were
single samples of the earlier recursively rejecting implementation, **not** current
runtime qualification. Current raw commands/results are retained privately under
`/var/tmp/vibe-kanban/worktrees/46e5-vd-multi-instanc/.workflow-evidence/task-0r5z/wave2/m2a`.
Repair/re-review invocations and results are retained separately in the sibling
`wave2/repair-m2a` directory, including focused regression logs, typecheck, full
focused tests and native fixture. Root padding lint is also retained; its reported
zero-rule coverage is not evidence of a meaningful padding-rule check for this scope.
Use the final retained test/fixture diagnostics for this increment; do not compare
single samples as performance improvements.
