# Native develop preview

`createDevelopWorkflow(ports, { maxRounds: 6 })` in `workflow.ts` is a reusable
TanStack `createWorkflow` definition (`develop`, `v1`). It does not construct a
runtime, database, model, sandbox, or backend. Canonical structural contracts and
runtime schemas live in `contracts.ts`; every port returns a Promise. Agents
receive the native step AbortSignal separately from JSON inputs and outputs.

Compiled CLI syntax:

```sh
alohak run develop --workspace ./my-repo --task 'Fix parser and add regression coverage'
```

Relative source paths resolve at the CLI boundary. **The ordinary executable
still exits 1 with “Develop unavailable” and starts nothing unless a trusted
application supplies a host in process.** There is no demo-success fallback or
live product host. Existing local-budget, local-release and terminal commands are
unchanged. The compiled `lib/develop/cli.js` also exports the definition factory
and types are available in source `contracts.ts` (the package does not emit .d.ts).

## Compiled trusted application entry point

Future trusted launch code imports `runCli` from the compiled package's
`alohak/lib/cli.js` and supplies its host at startup (TypeScript contracts are in
source `develop/cli.ts`; this package does not emit declarations):

```ts
import { runCli } from 'alohak/lib/cli.js';

process.exitCode = await runCli(process.argv.slice(2), {
  developHost: trustedSingleRunHost,
});
```

`DevelopHost` is `(input: DevelopRequest) => Promise<DevelopOutcome>`.
`DevelopRequest` is `{ runId, workspace, task }`, with a fresh UUID and absolute
**source repository** path. This is not the provisioned task cwd: the trusted host
must select the immutable source base, provision a private workspace, translate
the input workspace to that task cwd, then admit/claim, protect and drive the
native definition. CLI parsing occurs once and host invocation occurs exactly
once per valid command. No retry/resend occurs on throw, invalid output or unknown
state. No host module paths, executable paths, environment injection or backend
selection are accepted through CLI arguments.

The awaited compact result is one of `{runId,status:'integrated',commit}`,
`{runId,status:'blocked'}` or `{runId,status:'unknown'}`. Integrated commits require
a full SHA and the exact generated run ID. Extra fields (including interviews),
wrong IDs and malformed results become unknown. Host exceptions also become
unknown without printing diagnostics. Only validated compact JSON reaches stdout;
exit is 0 for integrated, 1 for blocked/unknown. Host must project native main
results to this compact shape and keep reasons, interviews and diagnostics private.
An unknown result can follow side effects and is never permission to resend.
Importing `cli.js` does not execute commands, including stdin/evaluated ESM
launchers whose positional `argv[1]` is not a resolvable script. Entry detection
fails closed on filesystem resolution errors; ordinary bin/symlink invocation
continues to use the guarded default. Existing non-develop commands are unchanged.

Compiled tests launch a controlled trusted application outside the checkout,
block PGlite resolution, and verify awaited success, unique IDs, blocked/unknown,
malformed/private/wrong-ID results, exceptions, malformed syntax, no resend and
no runner storage creation. Stdin and evaluated ESM counterexamples with
positional arguments also verify silent import and exactly one explicitly
requested host invocation, while existing bin-symlink checks verify executable
routing. These qualify routing, not a live host or S3 bridge.

## Reusable single-run pilot host

`createPreviewDevelopHost` in `pilot.ts` implements the typed startup `DevelopHost`.
It is source-only (not added to the lightweight compiled package dependency
closure). A trusted application can link this module at build time and pass its
returned function to the compiled `runCli` above:

```ts
const developHost = createPreviewDevelopHost({
  setup: pinnedProvisioningSetup, // PreviewProvisionInput without runId
  agents: provisionTrustedRoles, // receives the actual provisioned workspace
  worker: admittedNativeWorker, // injected, no default or alternate engine
});
process.exitCode = await runCli(process.argv.slice(2), { developHost });
```

Startup setup pins canonical source, immutable base, private runsRoot, repo,
tool environment, checks and independent review authority. The host snapshots
mutable setup data and captures dependencies. It accepts one request only, checks
the source identity, provisions with the CLI-generated runId, binds roles through
`createPreviewPorts`, and issues one worker call with `{ workflowId: 'develop',
runId, input, ports }`. Input workspace is rewritten to the private task cwd.
The injected worker must admit/claim, protect ports, construct the existing native
definition once and return the native start/drive result. No worker is launched
implicitly. Host reuse, exceptions or uncertain state return unknown, never retry.

Run, task cwd, launch environment and staging destination are captured before
awaiting role provisioning or worker execution; later callback mutations cannot
redirect final verification. Integration attempts are tracked separately from
successful receipts. A caught integration failure is unknown unless independent
authority explicitly denied it and the original direct staging ref remains at
base. Lost publication acknowledgement is never treated as a clean rejection.

Success requires native `kind: 'completed'`, matching run/workflow IDs, native
`status: 'finished'`, an integrated main matching this invocation's successful
bound integration receipt, and the exact private staging ref still pointing to
that commit as a **direct ref** (exact refname/object ID and empty symbolic target).
A symbolic substitution resolving to the same approved SHA is unknown. Thus a worker's completion flag or fabricated output alone cannot
produce success. Blocked output is projected only without an integration receipt;
a contradictory blocked-after-integration result is unknown. Parent output
contains only runId/status/commit, never interviews or worker diagnostics.

Focused tests import the actual compiled route and connect this source host to
the real provisioner, native runtime and existing controlled MCP/Harness
transports. They perform two ordinary implementation commits, rejection/repair,
checks, independent exact squash approval and private publication; source bytes
stay unchanged. Tests corrupt native run/workflow identity, terminal status,
result kind, main commit and main status, and simulate a post-effect worker throw;
all remain unknown without resend. Independent authority denial projects blocked
without publication. Additional regressions throw after real Git publication
inside native integration (the workflow catches and journals blocked), substitute
a symbolic staging ref at the unchanged approved SHA, and mutate provisioning
identity during worker completion. Uncertain publication/substitution stays
unknown; original captured identity remains authoritative and no retry occurs. Existing completed-step replay tests remain in the suite.
This qualifies the in-process handoff, not a deployed launcher, S3 admission,
durable claims, crash reconciliation, live agents or OS isolation. An integrated
receipt is invocation-local: recovering a prior run needs authenticated durable
outcome inspection, not reuse of this host. Provisioned failed roots are not
cleaned/reset by this host; the trusted owner reconciles them.

## Trusted in-process assembly

`createPreviewPorts({ workspace, agents })` in `host.ts` binds the result of
`provisionPreviewWorkspace` with `createPreviewAgents` and returns `DevelopPorts`.
`createPreviewDevelop({ workspace, agents, maxRounds? })` is its direct convenience
consumer: it calls that assembly once and constructs `createDevelopWorkflow` once. Its `workspace` parameter is the typed provisioner
result, **not** a `PreviewHost` configuration. The assembly uses the already bound
`workspace.workspace` directly: it never constructs an unpinned replacement or
replaces its checks, environment or independent authority. It returns `{ workflow }`
for registration with an injected native drive. Matching role/launch/pin working
directories are required; input run and cwd, then prepared repo and base, are
validated before any role turn. Provisioner results are trusted host objects,
not serialized model inputs or a restart format.

The provisioned implementer launch environment is the sole SDK environment source.
An omitted `options.env` is populated; a supplied environment must match all keys
and values exactly, and a supplied cwd must match. Conflicts reject at assembly,
before role execution. The bound environment is detached and frozen, and SDK
options are copied, so later mutation or replacement of caller options or launch
environment cannot redirect implementation or interview launches. The external
reviewer host's actual launch environment remains trusted provisioning's duty.

```ts
import { createPreviewDevelop } from './host.js';
import { provisionPreviewWorkspace } from '../../task-workspace/preview-provision.js';

// Host integration sketch: provisionTrustedRoles is supplied by deployment.
// Trusted provisioning, never task/model inputs.
const provisionedWorkspace = await provisionPreviewWorkspace(trustedWorkspaceInput);
// Assembly binds SDK env/cwd from launches.implementer; supplied SDK settings
// must match exactly (env may be omitted). Launch the external reviewer host
// with launches.reviewer; the assembly does not spawn hosts.
const provisionedRoles = await provisionTrustedRoles(provisionedWorkspace.launches);
const { workflow } = createPreviewDevelop({
  workspace: provisionedWorkspace,
  agents: provisionedRoles, // PreviewProvision: native sessions, models, query/host
});
// After claimSingleRun admission, register workflow with the caller's native drive.
```

The workspace component verifies the complete ordered Git series, clean state,
candidate tree, pinned base and local destination. It creates a detached squash
with the same checked tree and publishes only to an unchecked-out destination
private staging branch using a locked local compare-and-swap. The provisioner
copies source objects into a private bare repository and creates a detached worker
worktree. Worker HEAD preserves its original series. Source refs, objects, files
and metadata remain unchanged. This is not a push, source branch update, checkout
of the destination, or force integration.

The agent component uses SDK MCP implementation submissions and independent
Harness bridge review submissions. Role instances live across repairs; the worker,
not the workflow journal, owns native sessions and handles. Interview sessions
are distinct and tool-free. No model or provider is selected by this assembly.
The assembly is source-only: it is deliberately not imported by the compiled CLI,
so its existing lightweight dependency/packaging closure remains unchanged.

## Single-use storage handoff (not S3 integration)

A storage worker that applies admission/protection to individual calls needs the
ports **before** constructing the native definition. After its existing admission,
assemble exactly once, wrap every workspace and agent method with the caller's
protector, then construct the existing definition once:

```ts
const ports = createPreviewPorts({ workspace: provisionedWorkspace, agents: provisionedRoles });
const protectedPorts = protectAdmittedCalls(ports); // caller-owned, fail closed
const workflow = createDevelopWorkflow(protectedPorts, { maxRounds: 6 });
// Register this one definition with the admitted native drive/store.
```

This is a handoff sketch: `protectAdmittedCalls` belongs to the storage caller,
not an exported implementation here. Do not also call `createPreviewDevelop`,
reassemble roles or run a second workflow. The caller owns claim lifetime,
protection availability, durable storage and uncertain-effect reconciliation.
No storage/backend selector, storage dependency or S3 behavior is introduced.
The convenience function does not add protection implicitly.

For a future parent, retain the child native `runId` together with the admitted
workspace pin and the final native result. A confirmed integrated child requires
that exact native run's validated `output.main` be
`{ status: 'integrated', commit: <full squash SHA> }`; expose only
`{ runId, status: 'integrated', commit }` as its compact outcome. This identifies
private staging integration, **not** integration into the source repo. A validated
blocked main maps to `{ runId, status: 'blocked', reason }`, never a commit success.
Absent/unreadable/malformed state, interrupted execution or uncertain effects
must remain `{ runId, status: 'unknown' }` pending inspection, not trigger replay.
An engine completion flag alone is not success. A durable recorded main can exist
while later interviews are incomplete, but consuming it before terminal output
requires an authenticated native journal read of `record-main`; there is no such
projection adapter here. Never include `output.interviews` in the parent handoff.

The focused host tests apply test-only caller protection to all extracted ports,
then execute the actual provisioner, transports and native workflow. They assert
real protection/effect order, original pins, exact approval/publication, and zero
new protected calls on completed-step replay even after protection becomes
unavailable. Initial unavailable protection blocks prepare before Git or role
effects and remains blocked on replay. This qualifies the callable handoff only;
it does **not** qualify the standalone S3 worker, claims or storage persistence.

## Trusted-host integration still required

1. Call `provisionPreviewWorkspace` for an exclusive credential-free local workspace, explicit checks and
   an independent `verifyReview` authority. Do not replace authority verification
   with an agent-supplied boolean or an unconditional acceptance callback.
2. Establish actual filesystem/process/network isolation and provision stable
   implementer/reviewer sessions plus separate interview sessions, explicit models,
   SDK query and Harness host. The `isolation: 'established'` declaration is an
   admission contract, **not** sandbox enforcement. Worker capabilities must deny
   delegation and reviewer edits. Live provisioning/restoration is not qualified.
3. Register the returned definition with the trusted native drive and store.
   Use the existing standalone S3 `claimSingleRun` admission boundary in its host;
   acquire the claim before driving and supply matching input/native `runId`.
   No S3 adapter or PGlite dependency is introduced here. Wire the CLI to that
   host only after its lifecycle and uncertain-effect handling are qualified.
   There is intentionally no arbitrary import/module path or backend selector.
4. Treat a blocked uncertain-effect result as a stop requiring inspection, not
   permission to restart. Calls have one attempt. Port exceptions are journaled
   as JSON failure values so completed-step replay will not retry them. Process
   death between an external effect and native step persistence remains an
   unresolved host reconciliation boundary; this code cannot promise exactly
   once external effects across that gap.

## Workflow behavior

Provision → implement → candidate → checks → independent review → integrate.
Failed checks skip review; failed checks or a revise decision send feedback into
the next implementation turn. Default is six rounds, configurable to any positive
safe integer, with no wall-clock product deadline. Candidate work, task/base,
ordered repair series and check/review/integration commit identity are validated.
A base-only candidate is rejected before checks or review. The validated candidate
SHA is retained as a scalar across every await. Every port receives isolated
snapshots, and validated outputs are detached before journaling and after replay;
ports cannot mutate workflow state through arguments or retained result objects.
Immediately before integration, the candidate, passing check and approval must
all match the original candidate SHA. The integration result is compared against
that same original SHA, not a mutable argument. No interface adjustment is needed.
Missing structured results and unexpected state block the main outcome.

`record-main` durably records `{status:'integrated',commit}` or
`{status:'blocked',reason}` before separate exit interviews for roles attempted.
Interview failures are reported separately and never change the main result.
Preparation failure has no participant to interview. A completed native run can
thus have a **blocked** main result: callers must inspect `output.main`, not only
the engine completion flag. Interview text is retrospective, never approval.

## Offline qualification

From the experiment directory, with installed dependencies and no package scripts:

```sh
node node_modules/typescript/bin/tsc --noEmit
node --import tsx --test src/local-runner/develop/host.test.ts src/local-runner/develop/workflow.test.ts
node scripts/build-cli.mjs
node --test tests/cli-package.test.mjs
```

Tests use controlled external ports with the actual native in-memory execution
store/runtime, including signal-driven replay. They exercise repair, cumulative
series, squash identity, stale/missing evidence, exhausted rounds, uncertain
integration, separate failing interviews and zero repeated port calls on replay.
Identity regressions reject base-only candidates and argument-mutating reviewers
with zero integration calls, in both source and compiled native execution. Further
source tests exercise nested input mutation, retained output references, and an
integration argument/result substitution (detected after the attempted effect).
The compiled package test runs outside the checkout through its bin symlink and
checks fail-closed routing without creating runner storage.

`host.test.ts` calls the real provisioner and passes its result directly into the
assembly, combining all production components with disposable Git repos and the
native runtime. Ordinary implementation commits use exactly the returned SDK
launch environment, with no fixture author identity or Git command overrides. Only conversation responses are controlled:
implementation dispatches through a real linked MCP client/server and review
through `createToolBridgeCore`, reusing the transport tests' public seams. No
model/provider call is made. The first real edit passes positive-input checks;
independent review inspects negative-input behavior and rejects it. Repair reuses
the original role sessions, appends a commit and adds regression coverage. Exact
squash approval is independently verified, then the local destination advances
one commit on private staging while detached worker HEAD retains two; the complete
source repository remains byte-identical. Both interviews assert that the native
main step already completed. A second case denies independent authority and
proves the destination stays at base despite an approving review submission.
Mismatched role cwd, input run/workspace and provisioned base fail before roles.
Additional regressions reject conflicting supplied SDK environments/cwd without
any turn or Git mutation. Both omitted and matching SDK env cases execute ordinary
commits after caller-owned launch/options mutation, with actual query options
asserted against the original provisioned snapshot; both interviews and completed
replay remain covered.

Signal-driven reevaluation after all effectful steps proves zero new conversation
turns/authority calls and byte-identical source and entire provisioned run (including Git objects,
refs, reflogs and index). This qualifies completed-step replay, **not** recovery
from a crash during a turn or between publication and journal persistence.
Temporary repos are removed after each test. Set `WIRE_EVIDENCE` to an existing
private evidence directory to place them there during execution.

Remaining unqualified boundaries: live SDK/Harness sessions, real isolation,
S3 persistence/restart, credentials, cloud deployment, crash-gap reconciliation
and the reserved self-development task. The offline local Git integration path
is tested; this does not establish live product readiness.
