# M2a / task-0r5z.3.1: trusted local two-repository provisioning

This is a runnable **library slice**, not a new execution engine or an integration
of `development-pilot/develop.example.ts`. Do not run that example to exercise it.

From `experiments/remote-composition-protocol`:

```sh
node_modules/.bin/tsx --test src/task-workspace/index.test.ts src/development-pilot/workspace-ranges.test.ts
node_modules/.bin/tsc --noEmit
```

## Contract

1. A trusted runner calls `pinWorkspace({ runId, source, repositories, agents })`.
   `source` uses `development-pilot/workspace-ranges.ts`'s `resolveWorkspace` for
   membership (explicit repositories or the existing injected nugs boundary).
   Exactly two authorized, distinct repositories are required. The separate local
   origin and destination mapping is trusted runner configuration, not agent input.
2. Each authorized branch resolves once to a full commit SHA. Persist the returned
   `WorkspacePin` in the runner's existing PostgreSQL/PGlite-backed state before
   provisioning. This module does not add a database, storage authority, or R2 path.
3. `provisionWorkspace(pin, absoluteRunsRoot)` claims `<runsRoot>/<runId>` with
   exclusive `mkdir`. It clones independent object stores (`--no-local`), fetches
   the exact pin, rejects symlink/submodule trees, checks out `task-runs/<runId>`,
   and removes origin. Run branches are private to each checkout, not created in
   the source repository. No commits, publication, or task change ranges are
   generated. Membership and branch ancestry are **not** task commit discovery.
4. Each agent gets its configured stable absolute cwd, `exec`, and TanStack's
   `createExecBackedGit` status/branch helpers. Shell execution uses the existing
   TanStack `SandboxProcess.exec` contract, not a bespoke agent transport. The
   installed Docker provider remains untouched; the separate TanStack local-process
   provider is not installed, so this slice supplies a minimal Node exec bridge
   instead of adding dependencies or advertising a full `SandboxProvider`.
5. Warm resume verifies the exact persisted pin, checkout root, private branch,
   pinned ancestor, and paths without resetting working edits. A missing checkout
   can be reconstructed at the same location from the **same stored pin**, even
   after the source branch is force-moved to unrelated history (provided the old
   object has not been garbage-collected). It does not resolve membership or branch
   tips again. A partial claim fails closed; cleanup/retry is a trusted-parent task.

The local `workspace-state.json` is a private checkout identity marker, not a
replacement for the runner's durable pin authority. Reusing a run ID with a
changed pin fails. Different runs receive different roots and branch names.

## Safety and explicit limits

- Validate repository membership, identifiers, local credential-free origins,
  relative target paths, repository overlap, and per-agent cwd before Git work.
  Absolute origin paths are never URLs; real remotes are deliberately unsupported.
  Trailing slashes are rejected before overlap checks (including on restored pins),
  so same-origin aliases cannot evade identity or nesting comparisons. Tests cover
  identical origins, trailing-slash aliases in both orders, nested origins in both
  orders, and a runs root nested inside an origin.
- Reject symlinks in existing ancestors, origin trees, checkout trees, and on each
  command/resume; reject tracked symlinks and gitlinks before checkout. Agent cwd
  must exist inside a repository. Command cwd overrides must remain inside the run.
  Git status/branch helpers are bound to the validated agent cwd: an optional
  directory must equal that exact absolute cwd, and every call rechecks symlinks.
  Tests cover outside-run and sibling-repository arguments, symlink aliases, and
  replacement of the bound cwd with a symlink. This closes the separate `git -C`
  argument bypass; it is not a restriction on arbitrary shell commands.
- Commands receive a fixed PATH and isolated HOME, no inherited tokens, proxy/SSH
  state or user/system Git config. Hooks and credential helpers are disabled;
  Git protocols are restricted to local files. Caller environment injection is
  rejected. Failed commands expose no argv, stdout/stderr or underlying error.
  Successful shell output is deliberately returned to the trusted caller.
- **This is not an OS sandbox or a credential redactor.** Arbitrary local shell
  commands can read host files, use absolute paths, invoke networks, and write
  outside the run under the host user's privileges. Only use disposable trusted
  local origins and a trusted private runner directory; do not run untrusted agents
  or put secrets in the workspace. Symlink checks do not prevent adversarial TOCTOU
  races. Local-origin Git configuration is trusted, not exhaustively audited.
- Tester/reviewer read-only policy remains **instructions only**. No chmod trick
  or command filter is claimed as enforcement. `exec` is intentionally writable.
- Exclusive creation protects initial provisioning, not concurrent warm writers.
  The parent must serialize each run and preserve its pin authority; this slice
  has no distributed lease/fencing, automatic claim stealing, or agent spawning.
- Background spawn, harness middleware wiring, checkpoint snapshots, worker commit
  validation/materialization and workflow lifecycle integration are not implemented.
  The tests do not invoke models, nugs, Docker, Nix, or external endpoints.

## Remaining Docker/Nix and parent integration work

Adapt the same pin/identity contract to the installed TanStack Docker provider's
sandbox lifecycle and durable instance/checkpoint facilities; enforce mounts,
network/secret boundaries, stable in-container cwd and exclusive resume ownership.
Docker Git/shell resume still needs separate disposable-container evidence. No live
container was changed and no image was built here. Nix tooling/closure pinning,
project dependency availability and cold/warm environment realization are untested.
Wire trusted pins into the existing PostgreSQL/PGlite reference lifecycle before
production use; do not infer pins from a moved branch or replace that store with R2.

The focused tests print actual `coldMs`, `warmMs`, `restoreMs`, and `secondRunMs`
using `performance.now()`. These are single-host fixture provisioning timings,
including path scans and local Git, not model/container/Nix or end-to-end workflow
benchmarks. Both fixture repositories and all test commits are disposable and
removed after each test. No repository task commits are made.

## Recorded fixture measurements

Reviewer-fix validation on Linux x64, kernel `6.18.67`, Node `v22.23.5`, using the
installed `tsx` and the focused command above produced:

| Operation | Measured milliseconds |
| --- | ---: |
| Cold provisioning | 1571.276081 |
| Warm resume | 853.034543 |
| Lost-checkout restore | 1869.231588 |
| Separate run | 2205.515878 |

Provenance: `index.test.ts`, test `two-repo cold restore, moved branch keeps old
pins, warm resume preserves cwd and edits`. It creates two tiny local Git origins
(`api`, `web`) under a disposable directory in this experiment, each with one
`src/value.txt` file and an initial fixture commit. Only the implementer directory
is provisioned as an agent cwd; no live agent runs. Cold provisioning precedes
branch movement. Both origin branches are replaced with unrelated orphan roots;
warm resume retains a scratch edit, then the checkout is deleted and restored at
the same path using the serialized old pin. Timing covers each provisioning call,
not fixture creation, model activity, or branch mutation. These are single samples,
not statistically stable benchmarks; host load and filesystem cache are uncontrolled.
The test prints platform and timing diagnostics to allow fresh comparisons.
