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

## Trusted-host integration still required

1. Implement `DevelopPorts.workspace` for an absolute single-repo workspace:
   prepare isolated work with its original base; verify complete ordered task
   commit series; materialize a candidate squash on that base; run real checks;
   integrate exactly the checked and independently approved squash. Structural
   validation here is **not** Git/tree/cleanliness proof. Candidate SHA need not
   equal the last implementation commit; the host must prove the same tree.
2. Implement `DevelopPorts.agents` with distinct stable implementer/reviewer
   sessions across rounds. The worker, not the workflow journal, owns sessions,
   handles, permissions, role isolation and restoration. `implement` must return
   the cumulative series, preserving earlier commits during repairs. Feedback
   and round are sent to the same role port, not a new conversation definition.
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
node --import tsx --test src/local-runner/develop/workflow.test.ts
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
checks fail-closed routing without creating runner storage. These tests do not
qualify live sessions, real Git integration, S3 persistence/restart, credentials,
cloud deployment, crash-gap reconciliation or a self-development task.
