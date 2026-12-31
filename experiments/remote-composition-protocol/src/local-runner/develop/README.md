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

Relative paths resolve at the CLI boundary. **This command currently exits 1 with
“Develop unavailable” and starts nothing.** There is no demo-success fallback or
live product host. Existing local-budget, local-release and terminal commands are
unchanged. The compiled `lib/develop/cli.js` also exports the definition factory
and types are available in source `contracts.ts` (the package does not emit .d.ts).

## Trusted in-process assembly

`createPreviewDevelop({ workspace, agents, maxRounds? })` in `host.ts` combines
actual `createPreviewWorkspace`, `createPreviewAgents` and `createDevelopWorkflow`.
It returns `{ workflow }` for registration with an injected native drive. There
are no replacement ports or offline defaults in this assembly. Matching absolute
working directories are required before construction. No interface adjustment
was needed: the three committed structural contracts are compatible.

```ts
import { createPreviewDevelop } from './host.js';

// Both objects come from trusted provisioning, never task/model inputs.
const { workflow } = createPreviewDevelop({
  workspace: provisionedWorkspace, // PreviewHost: explicit checks, destination, verifyReview
  agents: provisionedRoles,        // PreviewProvision: native sessions, models, query/host
});
// After claimSingleRun admission, register workflow with the caller's native drive.
```

The workspace component verifies the complete ordered Git series, clean state,
candidate tree, pinned base and local destination. It creates a detached squash
with the same checked tree and publishes only to an unchecked-out destination
branch using a locked local compare-and-swap. Worker HEAD preserves its original
series. This is not a push, checkout of the destination, or force integration.

The agent component uses SDK MCP implementation submissions and independent
Harness bridge review submissions. Role instances live across repairs; the worker,
not the workflow journal, owns native sessions and handles. Interview sessions
are distinct and tool-free. No model or provider is selected by this assembly.
The assembly is source-only: it is deliberately not imported by the compiled CLI,
so its existing lightweight dependency/packaging closure remains unchanged.

## Trusted-host integration still required

1. Provision an exclusive credential-free local workspace, explicit checks and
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

`host.test.ts` combines all three production components with actual disposable
Git repos and the native runtime. Only conversation responses are controlled:
implementation dispatches through a real linked MCP client/server and review
through `createToolBridgeCore`, reusing the transport tests' public seams. No
model/provider call is made. The first real edit passes positive-input checks;
independent review inspects negative-input behavior and rejects it. Repair reuses
the original role sessions, appends a commit and adds regression coverage. Exact
squash approval is independently verified, then the local destination advances
one commit while worker HEAD retains two. Both interviews assert that the native
main step already completed. A second case denies independent authority and
proves the destination stays at base despite an approving review submission.

Signal-driven reevaluation after all effectful steps proves zero new conversation
turns/authority calls and byte-identical repo contents (including Git objects,
refs, reflogs and index). This qualifies completed-step replay, **not** recovery
from a crash during a turn or between publication and journal persistence.
Temporary repos are removed after each test. Set `WIRE_EVIDENCE` to an existing
private evidence directory to place them there during execution.

Remaining unqualified boundaries: live SDK/Harness sessions, real isolation,
S3 persistence/restart, credentials, cloud deployment, crash-gap reconciliation
and the reserved self-development task. The offline local Git integration path
is tested; this does not establish live product readiness.
