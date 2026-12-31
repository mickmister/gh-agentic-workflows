# M2a: native task workspaces (task-0r5z.3.1)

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

For later parent qualification, import `nativeFixture(session)` and provide an
async callback `(role, workspace)`. It invokes writer then reviewer sequentially
with the same checkout and separate agent launch descriptors. The parent must
create separate sessions and provide reviewer instructions; this callback alone
does not enforce them. A callback failure is a failure, not a fake success.
Session interviews, model behavior, tool quality and end-to-end acceptance remain
**later** evidence, separate from this subprocess/provisioning outcome.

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
