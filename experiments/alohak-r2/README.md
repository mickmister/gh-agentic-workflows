# Alohak: isolated native review on the standalone S3/R2 candidate

Focused runnable increment, not a replacement UI or a backend selector. This
consumer runs the **existing** `local-release` workflow and form validation from
`../remote-composition-protocol/src/local-runner/{workflows,forms,catalog}.ts`.
Bootstrap stages those files byte-for-byte; there is no second workflow implementation.
The legacy runner, tests and data are unchanged. No Postgres, PGlite, recovery
fork, SQL, file lock, model, Docker or external service is on this execution path.

## SQL-free single-goal result/wake experiment (offline only)

`src/goal.ts` adds `SingleGoal`, an **application-owned** conditional document at
`<host-prefix>/application-goals/<goal>.json`. It never reads or edits adapter
state, stores workflow history, fetches result payloads, admits tasks or runs an
executor/planner. The ordinary CLI is unchanged. Native TanStack remains the
workflow product; this is coordination data around it, not another orchestrator.

The reference model is
`../remote-composition-protocol/model/goal/Goal.fizz` at
`fad18ca66191c467490a058941b7353c7fa65533` (the inspected working copy matched).
The SQL comparison is `src/grouped-goal/store.ts` in that experiment:
`retainQualified()` verifies authority and fences retained execution before
committing result plus wake together; `accept()` checks revision and wake before
handling a pass. This increment deliberately starts **after** qualification. The
trusted host must provide an immutable, prequalified reference; validation of its
shape and exact binding is not evidence that source/check/review facts are true.

### Runnable API and boundaries

Construct `new SingleGoal(loopbackEndpoint, 'bucket', hostPrefix, goalId)` and
close it when finished. Only HTTP `127.0.0.1` origins are accepted. Real S3 SDK
**3.1075.0** commands/signing use fixed dummy credentials, `maxAttempts: 1`, no
region redirects and no provider configuration. There is no production activation
or CLI for this experiment.

* `create(source, goalScope, children)` conditionally creates revision 1 with
  `wake=1`, `handled=0`, no attempted executions and no results.
* `read()` returns state with an opaque ETag observation. It is also OpenPass /
  ReadQualified. Each client retains a private immutable copy. Observations are
  client-local and consumed by one transition, preventing accidental resend or
  caller alteration of a pass. Read again to recover after interruption.
* `attempt(observation, child)` marks that child attempted at the current planner
  revision, or advances an unfinished older execution generation to that revision.
  It never advances a completed child, changes its scope or runs work.
* `publish(observation, reference)` accepts exactly the retained goal, child,
  source, generation, execution revision, execution scope and goal scope. The
  immutable reference consists of object key, opaque version and digest. Its
  result and `wake+1` are a **single** If-Match replacement. Exact duplicates do
  not increment wake; a differing reference for a completed child is rejected.
* `accept(observation)` conditionally advances revision, sets `handled` to only
  the observed wake and `covered` to the observed result count. Any intervening
  object change fences the pass, so a stale planner cannot clear a newer wake.

Create uses If-None-Match `*`; replacements pass ETags back verbatim in If-Match,
never parse/increment them. Outcomes are `written`, `observed` (readback proves
retention), `duplicate`, `conflict` or `unknown`. Every invocation makes **at most
one PUT**. On any failed write it tries one GET, not another PUT. An exact retained
result or pass receipt can prove success even after a lost acknowledgment.
The durable planner receipt includes the exact originating opaque ETag from the
client's private capture, independent of edits to the returned observation. A
pass from another version cannot acknowledge this pass merely because revision,
wake and covered count match. HTTP 412 without matching retention is `conflict`,
including when readback fails. A nonconditional failure without positive
retention remains `unknown`, including when its readback is unavailable. No executor is rerun. A caller must reread and reconcile before
making a fresh conditional publication; there is no retry loop. Generation
advancement and stale executor publication also contend on this same goal ETag.

### Model correspondence and intentional limits

`create`, `attempt`, `read`, `publish`, and `accept` implement Init,
MarkAttempted/AdvanceExecution, ReadQualified/OpenPass, PublishQualified and
Accept respectively. Dropping an observation is InterruptBeforePublication.
Wake/result invariants, generation binding and planner covered-count invariants
are checked on stored document reads and before writes. One child's result does
not require the other child to have attempted. The model's Join action is **not
implemented**: this is result/wake publication only, not goal completion or task
admission. No scheduler, cross-goal reservation, SQL dependency, cron, delete,
list, cleanup or external effect is introduced.

Intentional model refinements: opaque ETags replace model integer versions;
a nonempty fixed child set generalizes its two children; generation equals the revision
at which execution was attempted, and can advance to a later accepted revision
only while unfinished. The API carries exact source/scope and versioned immutable
references instead of model result integers. A pass receipt retains the latest
accepted originating ETag/revision/wake/count for readback, **not** plan bodies or pass history.
There are no durable OpenPass records or arbitrary plan validation, unlike the
SQL store. A later pass may supersede a receipt, yielding conservative unknown
rather than guessed success. No model checker was rerun and these tests are not
an exhaustive proof. Public types/assertions do not enforce host authorization.

Each successful mutation validates schema and safe integer counters. The earlier
experiment-specific 16-child, 80-character ID, 1,000-character field and 256 KB
write caps have been removed; they are not model requirements or product policy.
Host memory, safe numeric representation and underlying SDK/service constraints
still apply. Reads buffer the full object. This assumes an owned key with trusted
writers; it does not qualify malicious/unbounded S3 responses, goal
lifecycle/ABA, cross-process planner tokens or external result retention. No cross-
goal exclusion is claimed; that is another lane's modelling responsibility.

### Verification and dependency friction

From this directory, with the installed dependencies:

```sh
./node_modules/.bin/tsc -p tsconfig.json --noEmit
# Separate command:
./node_modules/.bin/tsc -p tsconfig.json
node --test --test-concurrency=1 dist/test/goal.test.js dist/test/application.test.js
```

The tests use the existing conditional HTTP fixture and actual independent SDK
clients, not a mock command sender or a second state-machine implementation.
They read the same deliberately nonnumeric ETag, gate competing PUTs, assert a
412 loser, reread to retain both child results, and prove the stale planner leaves
new wake due. They cover foreign bindings, conflicting/duplicate references,
stale generations, independent-child progress, a dropped prepublication reader,
committed-but-lost responses, failed readback, pre-write failure, create conflict,
caller-mutated/foreign observations, exact stored state, ETags and PUT counts.
The prior application's discovery regression now requires **every** recorded
request to be GET/PUT on an object under its owned prefix; a bucket-root list
request cannot satisfy that assertion.

Previous reconcile increment results: separate installed typecheck **exit 0**; focused tests
**8 passed, 0 failed**, exit 0, **30.448 seconds**. Initial tests caught an
order-sensitive document equality bug in create readback; structural equality
fixed it and the retained final run passed. The first typecheck exceeded 60-second
bootstrap supervision without diagnostics; extended supervision completed cleanly.
Root padding fix/check and `git diff --check` also passed.

SDK 3.1075.0 was already pinned transitively; it is now an exact direct dependency.
Machine pnpm initially lacked its own pinned version metadata and then selected
incomplete caches. Offline failed attempts were retained. The final machine pnpm
10.15.0 install used the original recorded v10 cache with
`--offline --frozen-lockfile --ignore-workspace --ignore-scripts` and version
dispatch disabled; it completed exit 0 without downloads. No resolution versions
were changed. Raw commands/results stay private under assigned
`wave3/reconcile-r2/`. No providers, live credentials, network beyond loopback,
models, agents, Docker, adapter/UI edits or main-experiment edits were used.
Live R2 conditional qualification and the previous live application host gaps
remain **blocked and unchanged**; this is not production authorization.

### Planner-receipt correction

`test/receipt.test.ts` reproduces the two-client counterexample: A reads an ETag,
B attempts a child (changing only the version/execution), B accepts a newer pass,
then A's stale acceptance receives an actual HTTP 412. With the receipt fix, A
returns `conflict`, not `observed`, and the winner's bytes and ETag remain exactly
unchanged. The test also mutates both public observation versions, drops the
winning acceptance response, and verifies the true winner reconciles as
`observed` using its privately captured version. Request traces assert exactly
one PUT and one readback per attempted acceptance, with no resend. Another variant
fails the stale caller's readback: its known 412 still returns `conflict`. A lost
successful response plus failed readback remains `unknown`; another client can
inspect the durable winning receipt without writing. There is no durable replay
API or cross-process pass token introduced.

The prior experimental receipt shape omitted the originating ETag. Such objects
with a non-null old receipt are deliberately rejected by the new strict schema;
no migration, reset or cleanup command is provided. This remains an isolated
offline experiment, not a compatibility promise for stored deployments.

`test/goal-bounds.test.ts` roundtrips and accepts a goal exceeding all former
experimental size/count caps, using the same SDK/HTTP service. Focused verification
also retains all goal race/generation/result tests and the fresh-process
application test with its GET/PUT-only owned-object assertion.

```sh
./node_modules/.bin/tsc -p tsconfig.json --noEmit
# Separate command:
./node_modules/.bin/tsc -p tsconfig.json
node --test --test-concurrency=1 dist/test/goal.test.js dist/test/receipt.test.js dist/test/goal-bounds.test.js dist/test/application.test.js
```

Fresh verification: separate installed strict typecheck **exit 0**; focused suite
**12 passed, 0 failed, 0 skipped**, exit 0, **28.758 seconds**. Root padding fix
and final check plus `git diff --check` exit 0. Pre-repair counterexamples failed
as expected (`observed` instead of `conflict`, and `unknown` instead of `conflict`
when the stale caller's readback failed); raw evidence was preserved.
Fresh commands, failing pre-repair reproductions and final results are retained
privately under assigned `wave3/receipt-r2/`. Installed dependencies were reused;
no install, network beyond loopback, provider, CLI/adapter/UI changes or commits.
The model's exact-version Accept fence is now also reflected in reconciliation;
all previously documented qualification limits remain in force.

## Immutable cross-goal reservations (offline application protocol)

`src/reservations.ts` implements the ownership protocol in
`../remote-composition-protocol/model/goal/Reservations.fizz` and its README.
The SQL comparison is `grouped-goal/store.ts`: `gg_bindings` has primary key
`(workspace,task)`, and `accept()` reads each inserted binding back and compares
**goal, unit and task revision**. This implementation uses no SQL and imports no
legacy executor. It is coordination metadata, not another workflow history.
Native TanStack remains the product; the parent owns review/planning and Spec Kit
owns bootstrap scheduling. No provider, UI or adapter change is involved.

### Storage and runnable API

Construct `ReservationStore(loopbackEndpoint, 'bucket', sharedHostPrefix)` and
close it when finished. It uses the already installed S3 SDK **3.1075.0**, fixed
dummy credentials, `maxAttempts: 1`, no region redirects and HTTP `127.0.0.1` only.
All competing goals MUST share the same host-owned bucket/prefix coordination
domain; choosing a different prefix is not workspace exclusion. No credentials,
provider config, endpoint fallback, retries, transfer, expiry, delete, list,
timeout release, cleanup or dispatch API exists.

An immutable record contains exactly `format`, `workspace`, `task`, `goal`, `unit`
and `taskRevision`. Keys are
`<prefix>application-reservations/<hex-workspace>/<hex-task>.json`; lowercase UTF-8
hex is injective for the validated nonempty ASCII identifier strings. **Revision,
goal and unit are excluded from the key**: changing any cannot evade ownership.
No Unicode/case folding is applied. The trusted host supplies canonical IDs.

* `reserve(identity)` sends one If-None-Match `*` PUT. Success confirms that exact
  identity. HTTP 412 always means `conflict`, even for identical bytes, and cannot
  become confirmation through readback. Use explicit `reconcile()` after an
  earlier attempt, not another create. There is no automatic PUT retry.
* A lost/nondefinitive response triggers one readback. Only exact equality across
  the entire stored identity confirms; different identities conflict. Absent or
  unavailable readback after an uncertain write remains `unknown`.
* `reconcile(identity)` is a GET-only decision: `confirmed`, `conflict`, `absent`
  or `unknown`. Its returned object is **not** a publication capability.
* `createGoal(workspace, goal, plan)` conditionally creates an unpublished plan
  with revision 1. Plans contain nonempty units/task sets, exact task revisions,
  unique units and unique task coverage. No arbitrary count/size limits are
  introduced; safe integer and host/SDK/service constraints still apply.
* `readGoal()` captures the exact goal, workspace, plan revision, required set and
  opaque ETag privately. Caller edits, copied objects and another client's
  observations cannot supply publication authority. One transition consumes a
  captured observation.
* `changePlan(observation, plan)` conditionally advances an unpublished plan's
  revision, invalidating previous snapshots. It never changes reservations.
* `publishGoal(observation)` accepts **no confirmations argument**. It rereads
  every exact binding required by the privately captured plan. Missing entries
  return `incomplete`; conflicts/unknown reads cannot publish. Only then does one
  If-Match PUT publish that goal with its exact originating ETag, plan revision
  and complete binding set. Intervening goal changes reject with `conflict`.
  Lost publication ACK requires exact goal bytes on readback; failure remains
  `unknown`. No resends. A published plan is immutable through this API.

Reservation-plan goal objects occupy the separate
`application-reservation-goals/<hex-workspace>/<hex-goal>.json` namespace. This is
a narrow goal admission projection for the reservation experiment, **not a second
copy of `SingleGoal` state**: it contains only plan intent/revision/publication
metadata, not workflow/result/wake history. Existing `src/goal.ts` and its tests
remain unchanged. No bridge composes the reservation gate with `SingleGoal` or a
native dispatch path yet; neither that API nor CLI acquires new authority here.
A host must not treat a partial reservation or a local `confirmed` result as an
accepted plan or permission to dispatch. No execution is performed in this API.

### Model correspondence, witnesses and availability

`readGoal`, `reserve`, `reconcile`, `changePlan` and `publishGoal` correspond to
ReadPlan, Reserve, Reconcile, ChangePlan and PublishGoal. Process exit/restart
loses all in-memory observations, as DieBeforePublish/Recover lose confirmations.
Reserve returns normal ACKs when available rather than always losing them as the
model does; fault injection tests exercise the model's lost-response path. Exact
ownership GETs are safe to perform sequentially only because records cannot
transfer/delete, assuming linearizable durable storage and no outside writers.
The goal CAS separately enforces snapshot freshness. Reservation writes and goal
publication are deliberately not a multi-key transaction.

Tests concretely exercise the native witnesses ExactRetrySuccess (GET-only exact
reconciliation), ConflictingRetryRejected (same goal but changed unit/revision),
Competition, StaleBlocked, PartialUnavailable, WorkspaceIndependence and recovery
through publication. They compare actual stored bytes/ETags and SDK request counts,
not a handwritten copy of model transitions. Unlike the native model's Completion
and RecoveryCompletion witnesses, **execution is not implemented or claimed**:
our recovery witness ends at published metadata, not Dispatch. No model checker
was rerun and there is no composed proof with the earlier wake model.

Partial acquisition is intentionally not SQL rollback-equivalent. An owner can
exit with only an extra task reserved, leave the shared task absent and remain
unpublished. That immutable partial record still blocks competitors indefinitely.
Two owners may strand disjoint sets. Recovery can reconcile the exact original
identity and acquire missing tasks, but there is no fairness/progress guarantee.
Failure, cancellation and elapsed time do not release anything. Revisions do not
create a new owner. Safe release/migration/reclamation needs a separate reviewed
protocol; no automatic cleanup or lease is provided.

This assumes a trusted shared coordination domain with linearizable writes,
immutable/non-torn reservation objects, non-ABA opaque versions and trusted
canonical plan identities. Schema/shape does not establish user authorization,
source/catalog validity, fresh external task revisions or provider qualification.
Reads buffer complete objects. No discovery index, hostile-response bounds,
external effects, terminal lifecycle, actual crash/power-loss durability or real
R2 behavior is qualified. The previous live application host/cleanup gaps remain
blocked. A published record is metadata only, not a deployable execution feature.

### Reproduce with installed dependencies (no install or scripts)

```sh
./node_modules/.bin/tsc -p tsconfig.json --noEmit
# Separate command:
./node_modules/.bin/tsc -p tsconfig.json
node --test --test-concurrency=1 dist/test/reservations.test.js dist/test/reservation-failures.test.js dist/test/goal.test.js dist/test/receipt.test.js dist/test/goal-bounds.test.js
```

The new tests use actual independent SDK clients and a held HTTP PUT to force a
conditional-create race. They check changed goal/unit/revision conflicts, exact
lost-ACK recovery, unavailable reads, no retries, partial/forged confirmations,
correct goal/workspace/version capture, stale publication, lost publication
response, different workspaces and immutable ownership bytes. Two separately
forked offline test processes demonstrate acquisition followed by exit before
publication and fresh-process exact reconciliation/completion, with empty child
environments, dummy credentials and IPC-only synthetic configuration. No model
or agent is launched. A test supervision timer is not a product lease or release.
Final results: separate installed strict typecheck **exit 0**; serial focused
suite **17 passed, 0 failed, 0 skipped**, exit 0, **12.349 seconds**. Root padding
fix/final check and `git diff --check` exit 0. The initial run passed 16/17; its
failure used an asynchronous rejection assertion for a synchronous immutable-plan
error. Correcting that assertion left production behavior unchanged; the failed
run remains retained. The longer application/CLI/recovery suites were not rerun;
the focused run includes all existing single-goal, receipt and bounds regressions.
No installs, providers, credentials, external network, Docker, agents, commits or
other-worktree changes occurred.
Private commands, logs and exit records are under assigned `wave3/reserve-r2/`;
main verification is separate from later interviews.

## Reproduce (Node 22.23+, machine pnpm 10.33.2)

From this directory, supply a read-only local Git checkout containing the exact
approved commit. No network Git fetch, sibling node_modules or checked-in adapter
copy is used. `.build`, `dist` and node_modules are ignored. For a clean rebuild,
remove **only this directory's** `.build`, `dist` and `node_modules` first.

```sh
node --experimental-strip-types bootstrap.ts /path/to/tanstack-r2-upstream
pnpm install --ignore-workspace --frozen-lockfile --ignore-scripts
# Installed typecheck is intentionally separate from tests:
./node_modules/.bin/tsc -p tsconfig.json --noEmit
./node_modules/.bin/tsc -p tsconfig.json
node --test --test-concurrency=1 dist/test/recovery.test.js
```

No package scripts are required. Bootstrap verifies commit
`d95389ad1fba4a2a6cfa7e8d3709e7c80c833c9b`, archives **only**
`standalone/workflow-store-s3` (NOT `packages/workflow-store-s3`), installs with
that package's frozen lock and scripts disabled, and invokes its installed tsc.
The consumer's separate frozen lock installs the emitted public package export
through a local `file:` dependency, with official npm core **0.0.5** and runtime
**0.0.4**. `--ignore-workspace` keeps the existing experiment's fork overrides out.
Tests verify actual consumer AND installed adapter resolution and versions.
After changing adapter build products, clean/restage/reinstall rather than using
a stale pnpm file-package snapshot. No runtime monkeypatches or private imports.

## Callable API

Import `createR2Runner` from `dist/src/runner.js`; provide the standalone store's
explicit options. The maintained `test/worker.ts` is a concrete **loopback-only**
caller and intentionally refuses provider endpoints. It uses dummy local fixture
signing strings, not ambient credentials. The production operation CLI below is
separate from provider qualification; it does not run qualification or cleanup.

* `run('local-release', { release: '1.2.3' }, runId)` validates input, conditionally
  creates once, checks the atomic creation result, claims a unique UUID owner,
  and drives the real handler to pause. An `existing` result rejects without
  claiming or driving—even with identical input. No existence precheck is used;
  recovering existing work requires the separate explicit `recover(runId)` call.
* `inspect(runId)` returns the native form and exact workflow ID/version,
  step, signal name and last durable event revision. There is no discovery scan.
* `answer(review, answers)` reloads that wait, compares every identity field,
  normalizes answers against the **persisted** form and calls conditional native
  admission once. It does **not** drive. Only `delivered` is success. Stale,
  already answered, malformed and non-admitted requests fail, without blind retry.
* `recover(runId)` explicitly claims and drives the known persisted run, including
  an accepted pending envelope after process exit. Terminal states return without
  replay. Unknown versions/IDs fail closed.
* `status(runId)` reads persisted output; `close()` disposes the SDK client.

Every drive uses `claimSingleRun`, a fresh owner and opt-in renewal (60-second
lease, 10-second interval). The workflow is loaded before claiming; then the
adapter's `drive()` owns release on every exit. The consumer does not issue a
second release or retry after an uncertain drive/release outcome. There is no direct
`defineWorkflowRuntime` store injection. True conditional writes are required.
The adapter atomically binds admission to the latest native wait/version/history,
rejects conflicting answers and consumes the envelope with native resolution.
This workflow has one immutable review wait; the API is not a general multi-wait
or workflow-migration admission protocol. It is not an authorization boundary.
There are no effectful callbacks here: readiness calculation never deploys.
Adding effects requires separate `worker.protect`, cancellation and receiver-side
idempotency/fencing design; this increment grants no exactly-once effect claim.

## Stdin-only operation CLI (after parent-owned provider qualification)

`src/cli.ts` executes exactly one JSON command per process and exits. No command
arguments are accepted. Build using the installed tsc above, then run
`node dist/src/cli.js` inside the parent's existing **Varlock-supplied** environment.
This CLI neither invokes Varlock nor reads dotenv files, credential files or
sessions. Do not put secrets in argv, shell history, stdin commands or logs.
No provider command was executed for this increment.

Required explicit environment (no defaults or ambient credential fallback):

| Variable | Contract |
| --- | --- |
| `AWS_ENDPOINT_URL_S3` | HTTPS origin `https://<32-lowercase-hex-account>.r2.cloudflarestorage.com`; no userinfo, nonstandard port, path, query or fragment |
| `S3_CACHE_BUCKET` | Existing private bucket, 3–63 lowercase letters/digits/hyphens |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Explicit scoped credentials supplied by Varlock |
| `AWS_DEFAULT_REGION` | Explicit region (normally `auto` for R2) |
| `ALOHAK_R2_PREFIX` | Dedicated isolated `deployment/<name>/`, name 1–64 ASCII alphanumeric/underscore/hyphen, first character alphanumeric |
| `ALOHAK_R2_CONDITIONAL_WRITES` | Exactly `QUALIFIED`, an operator assertion of **completed** qualification, not a qualification mechanism |

The parent must verify least privilege, bucket privacy, isolation, no independent
writers/lifecycle deletion, and conditional-write semantics before supplying that
assertion. `test/`, `qualification/`, arbitrary prefixes and loopback endpoints
are rejected by ordinary execution. stdin cannot set endpoints/configuration.
There is no bypass environment variable or CLI flag for local tests.

Each of these is a separate stdin JSON document, not a batch or JSONL stream:

```json
{"operation":"run","runId":"release-2026-01","workflowId":"local-release","input":{"release":"1.2.3"}}
{"operation":"inspect","runId":"release-2026-01"}
{"operation":"status","runId":"release-2026-01"}
{"operation":"recover","runId":"release-2026-01"}
```

`runId` is mandatory, stable and 1–128 ASCII alphanumeric/underscore/hyphen
characters, starting alphanumeric. `local-budget` is also supported with its
existing input schema. Duplicate IDs reject; only `recover` resumes existing work.
Retain the complete JSON returned by `inspect` privately. To answer, send:

```text
{"operation":"answer","review":<complete retained inspect object>,"answers":{"checks":["tests","docs","rollback"],"summary":"Reviewed"}}
```

The placeholder must be replaced with the original object, without altering its
run/version/wait/revision. Do not obtain a fresh descriptor merely to force a
stale answer through. Answer admission returns `{"kind":"delivered"}` and exits
**without driving**; explicitly issue `recover` for that ID, then `status` to read
persisted output. An uncertain outcome is not permission to invent a new ID,
retry a mutation or replay effects; use explicit private readback/reconciliation.

stdout contains only the requested JSON result (or `null` for absent inspection /
status), with no progress logs. Treat it as private: it contains forms, inputs,
answers and outputs. Use an existing private pipe or owner-only files (`umask 077`),
not shared terminals or hosted logs. Failures return exit 1, empty stdout and one
fixed stderr code: `ALOHAK_CONFIG_INVALID`, `ALOHAK_COMMAND_INVALID` or
`ALOHAK_OPERATION_FAILED`. No raw validation/SDK exceptions or credentials are
printed. There is no CLI-imposed command byte limit; unknown fields and multiple
commands reject. JSON is buffered in memory, so available host memory still
applies; existing workflow schemas and adapter document limits are unchanged.
Operation plus close failures emit exactly one error line, with no partial result.
The process does not spawn subprocesses, scan runs, delete objects, retry operations
or obtain cleanup authority. Configuration validation is not authorization.

### CLI verification in this increment

```sh
./node_modules/.bin/tsc -p tsconfig.json --noEmit
./node_modules/.bin/tsc -p tsconfig.json
node --test --test-concurrency=1 dist/test/cli.test.js
```

Separate installed typecheck: exit 0. Compiled focused CLI tests: **3 passed,
0 failed**, exit 0, 18.760 seconds; loopback recorded 37 GETs and 14 PUTs.
Root padding fix and verification: exit 0. Fresh logs/commands/exit codes stay
private in the assigned `wave3/handover-r2/` evidence directory.

Tests exercise production validation before a forbidden factory, malformed and
stale commands, missing credentials, endpoint/namespace restrictions, fixed errors
even when a synthetic SDK exception contains synthetic credential strings, and
the actual executable's fail-closed path with an empty environment. The real
command dispatcher uses the existing loopback fixture via an **internal injected
factory only**, constructing and closing a new runner for each operation. No
production guard is weakened. It runs the existing release workflow, retains the
descriptor, admits once, explicitly recovers and reads exact persisted output,
and checks a real injected transport failure emits only a fixed error.

This CLI suite does not claim fresh OS processes for every successful operation;
that property remains covered by the previous approved recovery suite. The latter
was not replayed because runner/adapter logic is unchanged; only its test-only
scenario supervision increased from 150 to 300 seconds (not a product deadline).
No installs, cloud testing, live credentials, model calls or later interviews
were part of this CLI verification.

## Offline application qualification worker — live host integration blocked

This increment deliberately stops at the permitted **offline worker** fallback.
`src/application-worker.ts` exports `applicationAction(scope, options, action)`
for the existing synthetic `local-release` workflow, plus configuration/scope
validators. It is not a provider command, scheduler, reservation service or
cleanup utility. There is no stdin endpoint/prefix override or live executable.
Ordinary `src/cli.ts` still rejects every qualification prefix.

### Why a safe provider command was not added

The pinned `.build/adapter/qualification/run.ts` exports `runQualification()`
and `qualificationReport()`, but reservation, fresh UUID child creation, child
launching and scoped discover-before-delete cleanup are local closures inside
the full provider scenario. Reusing that function would rerun unrelated provider
qualification and launch its hardcoded adapter worker, not the existing application
runner. Those ownership/cleanup primitives are not public package exports. Copying
them here would create a second security-sensitive cleanup implementation.
No adapter changes, copied harness or destructive calls were added.

The future host must first expose/reuse a reviewed reservation and cleanup
boundary: fresh random UUID child under exactly
`qualification/tanstack-workflows-vk-46e5/`, successful create-only ownership
acknowledgment before granting scope, no authority after ambiguous reservation,
full bounded discovery before deletion, child teardown before cleanup, marker last,
no destructive retry, and a verified-empty or explicit unknown-residue report.
Until that integration is available, **do not run this worker against R2**.
Parent-owned user consent and completed provider qualification remain prerequisites,
not outcomes of these offline tests.

### Worker contract and future configuration preparation

`HostOwnedScope` requires `attempt`, exact base-plus-UUID `prefix`, and
`ownership: 'host-reservation-acknowledged'`. The worker validates that shape and
requires matching store options with `conditionalWrites: true`; a typed string
is **not proof of ownership** and cannot mint cleanup authority. The future host,
not the worker, must generate the fresh UUID and attest an actual acknowledged
reservation. The offline test owns a fresh empty loopback service instead.

`validateApplicationConfiguration()` performs no I/O and grants no authority.
It requires the ordinary CLI's canonical HTTPS R2 origin and explicit AWS
credentials/bucket/region/`ALOHAK_R2_CONDITIONAL_WRITES=QUALIFIED`, plus:

* `ALOHAK_APPLICATION_PREFIX=qualification/tanstack-workflows-vk-46e5/` exactly;
* `ALOHAK_APPLICATION_WRITE=I_ACCEPT_ISOLATED_TEST_WRITES`;
* `ALOHAK_APPLICATION_PROVIDER=QUALIFIED`.

These operator assertions are not verified qualification receipts. No real
configuration was loaded. The offline worker takes host-owned typed options;
there is intentionally no live bridge from this validator to a launching command.
Future secret isolation should follow the pinned harness: restricted child env,
IPC configuration, no credentials in argv, payload logs or public receipts.

### Reproduce offline verification with installed dependencies

```sh
./node_modules/.bin/tsc -p tsconfig.json --noEmit
./node_modules/.bin/tsc -p tsconfig.json
node --test --test-concurrency=1 dist/test/application.test.js dist/test/cli.test.js
```

`test/application-child.ts` is **loopback-only** and accepts one action by IPC,
with an empty environment, dummy signing strings, ignored stdout/stderr and a
fixed sanitized failure message. Every application turn starts a new OS process
and waits for its exit before proceeding. Only the synthetic loopback service
survives: run/pause, retain descriptor, admit answer, confirm pending envelope and
unchanged history after process exit, recover, and verify exact persisted output,
one `SIGNAL_RESOLVED`, one `RUN_FINISHED`, immutable history prefix and empty inbox.
The worker neither discovers nor deletes objects. No cleanup success is claimed.

Fresh verification: separate installed strict typecheck **exit 0**; focused tests
**5 passed, 0 failed**, exit 0, **40.340 seconds**. CLI regressions accept valid
JSON padded beyond the former 64 KiB limit, and check successful-operation/failed-close
and failed-operation/failed-close both emit exactly one sanitized error with empty
stdout. Root padding fix and verification exit 0. Commands, logs and exits remain
private under assigned `wave3/scope-r2/` evidence. Prior long recovery replay was
not repeated. No installs, provider commands, external requests, credentials,
Docker, models, agents or later interviews were used in this main verification.

## Meaningful focused verification (previous approved runner increment)

The test reuses the pinned candidate's real loopback conditional S3 HTTP fixture,
with the SDK serializer/signing path. Each operation runs in a **new OS process**
with only PATH in its environment. Processes share only the loopback object
service, not a runner closure, database, disk state or live worker. It verifies:

* real review pause and release-specific form; invalid input/unknown run denial;
* rejection of wrong workflow/version/step/name/revision and malformed answers,
  with unchanged durable history;
* one accepted answer, admitting process exit **before drive**, then direct
  resubmission of the retained original descriptor to the callable `answer()` API
  (no test-worker pre-inspection), which rejects both before recovery and after finish;
* duplicate IDs with conflicting release input AND a different workflow, tested
  while paused, with an admitted pending delivery, and after terminal completion.
  Original run, pending delivery, history, full object bytes and ETags stay
  unchanged, and the duplicate requests issue no mutation requests;
* injected failed conditional resolution, pending envelope preservation, another
  fresh worker recovery, exact final normalized output, immutable history prefix,
  one `SIGNAL_RESOLVED` and one `RUN_FINISHED`;
* terminal recovery/readback does not append events; actual request counts logged.

The loopback service stays alive in the test parent; this proves worker restart,
not service or machine power-loss durability. The first test run exposed two
incorrect test assumptions (ESM-only export resolution and native finish event
name); those were corrected, not hidden or waived. Raw command logs and exit
codes are retained privately under the task's assigned evidence directory, not
committed. Repair verification used the existing installed dependencies; no new
install or bootstrap was needed. Fresh commands/logs/exit files are in the private
`wave3/repair-r2/` task evidence directory. Actual repair results:

| Command (from this directory unless noted) | Result |
| --- | --- |
| Bootstrap and frozen install shown above | prior increment exit 0; not rerun for this repair |
| `./node_modules/.bin/tsc -p tsconfig.json --noEmit` | exit 0 |
| `./node_modules/.bin/tsc -p tsconfig.json && node --test --test-concurrency=1 dist/test/recovery.test.js` | exit 0; 2 passed, 0 failed; 137.462 seconds |
| Root `node_modules/.bin/tsx scripts/lint-padding.mts --fix`, then without `--fix` | both exit 0; 0 warnings/errors |

The successful repair run recorded 97 GETs and 17 PUTs (including the injected
failed resolution). Counts are observations, not provider cost estimates. The
initial increment's failed and passing logs remain in its original evidence
location; this repair has fresh separate passing logs.

## Qualification limits / non-goals

This is an isolated consumer increment, **not live R2 qualification** and not an
elimination of PostgreSQL from the entire repository. Provider consent and
qualification belong to the parent, separately from this main outcome. No live
provider writes or credentials were used. No later interview or model run is part
of this repair's main verification; the prior increment's separate exit interview
is not runtime evidence.

Unsupported: grouped-goal SQL queries, global inbox/discovery/sweep, UI wiring,
progress projection, autonomous scheduling, continuous timers, schema migration,
workflow version migration, arbitrary effect replay, all crash cuts, cross-host
clock skew, service durability, malicious writers and broad concurrency/load.
No recovery daemon or backend selection was added. Renewal is cooperative and
can expire under slow storage/event-loop delay; a failed claim/write is surfaced,
not retried. Ambiguous admission requires explicit readback/reconciliation, not a
new signal ID. Existing adapter bounds remain: default 1 MiB full-document
rewrites, persisted 1100 ms minimum PUT spacing, bounded scans, no independent
writers/lifecycle deletion. `conditionalWrites: true` acknowledges previously
qualified provider semantics, it does not establish them. Review the staged
standalone README and `qualification/README.md` for the full limits. This suite
does not rerun the adapter's whole qualification suite or legacy experiment tests.
