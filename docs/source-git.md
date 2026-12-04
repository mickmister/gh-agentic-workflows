# Private Node Git source snapshots (lane B)

This is the bounded source-resolution part of task-16a.12.7.5, not completion of
that task or deployment of a service. Import
`packages/workflow-tools/src/source-git.ts` directly from trusted Node host code.
It is intentionally not imported by the browser/Pi/MCP entry points. No package
metadata, shared schemas, live adapters or deployment loader are changed.

## API and authority

`new SourceGitResolver(configuration)` copies and validates a strict configuration:

```ts
const resolver = new SourceGitResolver({
  workspace: 'my-workspace',
  root: '/canonical/host-owned/sources',
  bindings: [{
    repo: 'app', repository: 'owner/app', path: 'app',
    branch: 'refs/heads/main', context: '0123456789012345678901234567890123456789',
  }],
});
const snapshot = await resolver.resolve(
  { kind: 'development', repos: ['app'] },
  { signal: hostSignal, timeoutMs: 30000 },
);
```

The illustrative context must be replaced with an existing exact commit. Only
the trusted host constructs configuration. Never expose the constructor or
configuration fields as model tool arguments. The requested union is either
`{kind:'development', repos:string[]}` or
`{kind:'review', changes:[{repo,base,head}]}`. Both reject additional fields;
requests cannot override directories, repositories, refs, executable or Git argv.
Aliases, repository identities and paths must be unique/nonoverlapping. Membership
is the configured bindings, not a caller-selected subset of the resulting vector.

The host binds repository identity by an exact credential-free local origin URL:
`https://github.com/owner/repo` with optional `.git`. Other schemes, duplicate
origins and mismatched identity fail. This verifies configured local metadata,
not remote cryptographic provenance: a trusted host must supply the repositories
and protect their configuration/object stores from concurrent hostile writes.
No network identity lookup, remote rewrite or fetch occurs.

## Snapshot semantics

Every configured member appears in `snapshot.sources`, validated with the existing
strict `sourceVector`. Unrequested members retain their configured `context`
commit (without a base), and that commit must exist locally as a commit object.
Requested development members capture their configured branch exactly once in the
resolution pass, using a fully qualified `show-ref --verify`. Both `base` and
`commit` are that initial head; `initialHeads` records these development aliases.

Review requires full lowercase 40-digit SHA-1 base/head commit object IDs, not
abbreviations, expressions, annotated tags, trees, blobs or symbolic refs. The
head must be an ancestor of (or equal to) the captured authorized branch tip; the
base must be an ancestor of (or equal to) the head. Historical reviews and an
empty base=head range are permitted. A locally available unrelated commit is
not authorized merely because it is present. Short/ambiguous ref names are
rejected at configuration, rather than resolved by Git precedence. A same-named
tag cannot affect the configured fully qualified branch.

The result `{workspace,sources,digest,initialHeads}` is deeply frozen data, with
no callbacks or lazy reads. `digest` uses the existing workspace-bound,
order-independent `sourceVectorDigest`, including unchanged dependency context.
Retain this result (or serialize it into trusted durable admission state) for
retries and later execution. Calling `resolve` again explicitly creates a **new**
snapshot and may capture new branch heads. This module does not silently refresh
an old snapshot, provide an admission cache, or authenticate serialized snapshots.
The host must not treat caller-supplied serialized data as trusted resolution.

This is a sequential read pass, **not** a cross-repository atomic transaction.
Branch movement after capture does not rewrite the returned vector. The host
must manage object retention and concurrent writers; later garbage collection
can make a previously captured commit unavailable. Dirty working files are
irrelevant to commit resolution and remain untouched; detached HEAD is likewise
irrelevant because only configured branch refs are read.

## Bounds and supported repository state

Normal SHA-1 repositories and bare repositories are supported. Root/path ancestors
and Git metadata must not be symlinks. Nested member paths cannot traverse `.git`,
`..`, absolute paths or symlink directories. Gitfiles/linked worktrees, shared
object alternates, grafts, shallow/partial clones, config includes, and worktree
config are explicitly unsupported. Special metadata files (including FIFOs, sockets
and devices) are rejected before Git is invoked. Metadata traversal is bounded to
100,000 entries and observes cancellation. Config must be a regular file of at
most 1 MB: its opened descriptor is rechecked, reads are capped even if it grows,
and streaming reads observe cancellation. Nonblocking/no-follow open flags where
available avoid blocking on a swapped FIFO or following a swapped symlink. Replacement objects are disabled. Repository
metadata is checked before invoking Git; checks are not an OS sandbox or a defense
against a host-authorized concurrent process swapping files between checks.

Subprocesses use argv arrays with no shell and ignored stdin, scrub inherited Git
configuration/environment overrides, disable global/system config, fsmonitor,
hooks, lazy fetching, optional locks, protocols and prompts. Each invocation
shares one resolution deadline (default 30 seconds, maximum 180 seconds) and the
host abort signal. Output is bounded to 1 MB per stream. Cancellation sends TERM
then KILL to the process group on POSIX, waits for the direct Git child's close,
and sends a final group KILL before preserving the first failure reason. This
establishes direct-child closure and group signal delivery, not synchronous
descendant disappearance: Node cannot reap orphaned grandchildren, whose exit
and reaping are scheduled by the OS and its reaper. Descendants that deliberately
escape the process group are outside this mechanism; this is not a sandbox. On Windows only the direct Git process can be terminated by this
implementation; descendant process-tree termination is not qualified. Traversal
checks observe the deadline between filesystem operations; Node filesystem calls
are not forcibly interruptible. Git failures preserve actual status, termination,
argv and bounded stderr in `SourceGitError`; spawn and abort errors are not
relabelled as missing refs or ancestry failures. Treat diagnostics as private host
evidence, not automatically safe model-facing messages.

No fetch, push, checkout, source write, ref update, workspace provisioning,
publication or delivery operation is implemented. Worktrees, repair, durable
admission, adapters, multi-repository execution and non-force verified delivery
remain follow-up scope. Candidate freezing/publication/reviews and any integrated
SHA requalification remain host responsibilities, not approval granted here.

## Setup and checks

Use the existing `packages/workflow-tools/package-lock.json`, Node >=22.19 and
Git on PATH. This slice was exercised on Node 22.23.4, npm 10.9.9 and Git 2.56.1;
no new runtime dependency or environment declaration was necessary. Run from
`packages/workflow-tools`:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run check
npm test
npm run bundle
```

The new tests create actual temporary normal and bare Git repositories under the
role's HOME, clean them in finally blocks, and compare file-content digests to
prove successful/failed reads have no source/ref effects. They cover branch
movement, dependency context, identity/order, ancestry, unavailable/noncommit
objects, authority/ref/path rejection, unsupported states and real subprocess
cancellation. POSIX lifecycle tests wait for readiness of a real Git local alias
and its controlled child before host cancellation or deadline expiry. The alias
ignores TERM to exercise KILL escalation; after rejection, the tests require Git,
alias and child PIDs to disappear within a separate five-second observation
deadline, and verify unchanged repository digests. The bounded poll accounts for
asynchronous signal delivery/orphan reaping without accepting persistent leaks.
An earlier immediate PID check intermittently failed in independent testing even
though the PIDs disappeared on subsequent inspection; same-tick disappearance is
not the subprocess API guarantee.
Separate real-Git cases cover output termination and truthful spawn failures.
FIFO/config-size regressions use real repositories and bounded test deadlines.
The local alias is test-only runner fault injection, never resolver request
authority. Existing 16 tests and both browser bundles remain independent checks.
Linux execution does not qualify Windows/macOS process lifecycle behavior.

Inspection encountered missing `rg`; the task-local repair command was
`nix shell github:NixOS/nixpkgs/b6018f87da91d19d0ab4cf979885689b469cdd41#ripgrep --command ...`,
reusing the repository's pinned feasibility Nixpkgs revision. Ripgrep is inspection
only, not a project dependency. No Nix flakes, locks or host trust settings changed.

## Combined deployment-loader compatibility

The lane A deployment loader remains a separate portable module. Trusted Node host
code can pass a retained `snapshot.sources` directly as `loadDeployment`'s
`sources` configuration, alongside independently authorized `deployment` and
`runtime` pins. The loader validates/copies that vector; it does not call this
resolver or refresh branch heads. The combined-tree regression creates real Git
repositories, captures a development snapshot, moves the branch, and checks that
deployment provenance retains both the initial head and unchanged dependency
context with the same digest and no further repository effects. Its catalog
reader is an injected pinned-blob fixture, not a qualified live Git transport.
This compatibility check does not wire either module into live adapters or add
admission, execution, publication or delivery authority.
