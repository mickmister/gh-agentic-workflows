# TanStack grouped workflow experiments

This directory contains the reviewed local grouped workflow core and its earlier
protocol and factory models. `src/grouped-goal/` implements explicit task targeting,
constructor-bound services, agent plan acceptance, PostgreSQL admission and exact
candidate/check/reviewer result qualification.

The current lifecycle increment is incomplete. Planner instructions now explain
the structural rules. Outcomes and rationales no longer use the 500-character
identifier limit. Diagnostics distinguish submission errors, revision conflicts
and invalid host configuration.

`src/grouped-goal/lifecycle/` adds private chunked evidence restoration and an owned
local OTLP receiver. Its native test captures a complete 26 MB request, exports
the stopped service, and restores its data and a new process in fresh HOME.
The feature has an optional receiver startup and health hook. Its authored
pause/checkpoint/restore path is not connected to these helpers, and the service
test does not qualify the feature lifecycle. Genuine grouped Pi-session pause
and restoration are not implemented.
An upstream inference outage interrupted implementation before that integration
and before independent review. The recorded local checks are not release approval.

The storage helper currently uses one immutable snapshot namespace per supplied
execution/owner. Repeating the same snapshot reconciles its bytes. Changed content
needs a separately admitted snapshot identity before use in a multi-checkpoint
workflow. It must not silently replace existing paged indexes.

Run the focused contracts with `pnpm test:lifecycle:contracts`.
For service and storage qualification, set `LIFECYCLE_EVIDENCE` to a new owned
evidence directory and `GROUPED_MINIO_BINARY` to the pinned MinIO binary, then run
`pnpm test:native:lifecycle`. The test checks the binary hash before use.
Use `pnpm typecheck` for the experiment's source and test types.

The TanStack tarballs remain local experimental fork packages. Actions/Fly
activation, native session restoration and production source delivery remain
unqualified. The sections below describe the earlier protocol model.

## Earlier executable vertical model

This experiment runs **actual TanStack Workflow** in separate Node OS job processes.
It is not a new replay engine, general graph scheduler, GH adapter, or Spec Kit
replacement. It demonstrates a proposed application-level typed call/join protocol.
No model inference runs. The “agent” is an explicitly scripted fixture seeing the
complete three-entry fixture catalog and its notes, not semantic ZFC intelligence.

```sh
pnpm install --frozen-lockfile
MODEL_EVIDENCE=/absolute/owned/evidence pnpm test
pnpm typecheck
# Native path: MODEL_EVIDENCE must be an owned child of a directory containing
# native/minio and native/minio.sha256sum from the pinned official GitHub asset.
MODEL_EVIDENCE=/absolute/owned/team/native-run pnpm test:native
```

`integration.ts` starts one loopback PGlite store server and invokes `job.ts` in
fresh OS processes with the same workflow registration. This is a **store-method
RPC**, not remote execution inside the server: actual workflow handlers and replay
run inside each job. Never open the same PGlite directory concurrently. A graceful
store-server restart and retention test is included. `test:native` instead starts
an owned native PostgreSQL 15.20 cluster using machine immutable binaries and the
same actual TanStack store methods. The RPC server trusts its local test caller and is not a secure
multi-tenant endpoint; it must not be deployed.

## Implemented application protocol

- Immutable `Ref<I,O>` + Zod validation, stable `(parent,callKey)` ID distinct from
  physical `job:PID:UUID` attempt identity.
- `admit(ctx,parent,key,ref,input)` records one durable call/dispatch obligation
  before its step checkpoint. Duplicate insert attaches; conflicting input rejects.
- `join(ctx,call)` checkpoints a real `ctx.waitForEvent`, then re-reads retained,
  validated `Outcome<O>`. Children never write the parent's history directly.
- Trusted test `dispatch` receiver resolves an admitted allowlisted version,
  invokes actual `runtime.startRun`, and retains terminal result before wake.
- Bounded `wake` scans retained results and only signals an already matching
  checkpointed wait. Results are not discarded or prematurely acknowledged.
- Child failure is retained as `kind:'failed'`, not encoded as a success.

The fixture graph admits A+B, starts them in parallel processes, admits C after
qualified A while B's clarify child waits for human input, then admits D after B+C.
The human signal completes the clarify workflow, whose result resumes B, whose
result resumes the goal. Another scenario completes B before the goal joins it.

**Important observed runtime behavior:** sending an unmatched signal does not
buffer it for a later wait; the original optimistic wake fixture failed. Keep the
result obligation until a matching wait is persisted, then retry a bounded receiver
invocation. Because an earlier result can be visited before a wake creates its
matching wait, another bounded invocation can be required. Failed runs/logs remain
in task evidence; tests do not hide this limitation.

## Dependencies and boundaries

`vendor/*.tgz` are explicitly **local experimental built fork packages**, not npm
releases: TanStack source worktree `tanstack-delivery-recovery`, commit
`30511ade64f4239127f5443680a0cb3420e8ee66` plus the reviewed 19-file working tree.
Dist artifacts copied read-only; only their `workspace:*` package dependencies were
rewritten to exact versions for isolated installation. Source fork was not modified.
Package hashes and fork diff/status are in task evidence. No sibling dependency
symlink; machine pnpm shared store; exact direct pins and full independent lockfile.

The original round did not run BacklogHQ/MinIO; its failed source builds and logs
remain preserved. **The second round runs actual upstream Git-distributed BacklogHQ**
committed engine dist at `b449d9fa975e5773b815f8730aeb17cdf029cfc8` (MIT), vendored
unmodified under `vendor/backlog`, using released `@backloghq/agentdb@2.3.0` and
`@backloghq/opslog-s3@0.4.1`, not a generic tracker substitute or provider fork.
Official native MinIO `RELEASE.2025-09-07T16-13-09Z` binary SHA256 is
`7c5bd8512c6e966455b1d198209358b2d191c77a83ab377c4073281065fb855f`.

`backlog-job.ts` is a separate scripted planner process which writes A/B/C/D UUID
tasks, actual dependency UUIDs and annotations to MinIO. A fresh process with its
own HOME/cwd reads the remote tasks; their accepted graph, typed choices, source
scope/revision and notes drive `graph-goal` admissions and join ordering. All later
Backlog processes also use independent empty local directories. Completion and
reopen are verified by cold reads. Serial integration is not distributed graph CAS.
Scripted qualification/source fields are fixture data, not development proof.

Native adapter uses explicit env allowlists and unique HOME/cwd per process. MinIO
uses a small owned `/dev/shm` namespace because the main filesystem's free space is
below the unmodified server's 1% threshold. Objects are archived to evidence after
shutdown and namespace removed. This tests fresh-process remote object persistence,
not power-loss durability of tmpfs. Ephemeral credentials stay in memory/process
environment, redacted from any native output before evidence. The native test also
asserts an independent admitting producer exits before dispatch, correcting R1;
original PGlite test only claims graceful server restart, not producer death.

The original graph is hand-coded; the native path consumes an accepted graph but
is still a fixture, not a generic autonomous decomposer. There is no complete real
workflow catalog, Backlog qualification/invalidation ledger, actual native agent
session/tool invocation, live dispatch worker,
SIGKILL-at-every-window test, cancellation, schema upgrade, multi-writer fencing
proof, malicious-input/authentication, or notification ACK/retention GC protocol.
`ctx` bridging uses `any` in this bounded model; typed public refs/outcomes are not
a claim that the entire workflow context DSL is polished or fully type-safe.

## Internal macro worker and human-response boundary

`src/grouped-goal/runner.ts` adds constructor-bound `MacroWorker`. Trusted host
construction supplies the authenticated `GoalServices`, registered native runtime,
`HumanBoundary`, finite worker budget and optional before/after fast paths.
`drive(goal, unit)` checks retained execution admission and graph prerequisites
before hooks, uses the admitted workflow ID/version and stable binding with native
`startRun`, and reports native status separately from application `qualified`.
A native finished run is **not** qualification. Existing `retainQualified` remains
the sole verified result+wake transaction; v1 feature/goal definitions, normal
schemas and attempted/attached transport semantics are unchanged. `reconcile()`
uses existing retained wakes and accepted dispatch obligations, not callbacks.

`src/grouped-goal/human.ts` adds application-only request/reply tables. Trusted
services call `admit` with the admitted unit and exact native target; caller JSON
can only contain `{request, key, answer}`. Actor, task coverage, generation,
execution binding and authority are derived and retained server-side. Exact
duplicates reconcile; conflicting answers/keys, foreign actors, unknown targets,
stale admissions and resolved new requests refuse. Authenticated identity must
come from the trusted host; this is not a browser authentication implementation.
Payloads are JSON (approval answers are `{approved, feedback?}`), without arbitrary
text/history caps. Identifier strings are not reused as authored answer storage.

Definitions using this boundary must give each wait occurrence a unique explicit
native `id`. A signal request may be admitted before wait publication, and its
reply retained early; delivery waits for the exact step/name and native history
index. Later same-name waits use different step IDs, never an old answer. Native
approval requests must already exist: admission requires their exact generated
`approvalId`, not an invented early approval capability. Trusted construction must
bind matching native store/runtime; registration and definition/resource pins
remain the deployment/catalog owner's responsibility, not caller authority.

`respond` commits before `deliver`. Worker-side delivery releases application
connections and row locks before native `deliverSignal`/`deliverApproval` or any
resumed workflow code. Immutable replies and exact targets share native delivery
idempotency identities; concurrent calls reconcile read-only native history. The inbox is consumed only after
matching native resolution history, not a runtime return code. A lost ACK after
native completion reconciles history in a fresh process without replaying model
work. Pending accepted native deliveries remain native lease/sweep obligations.
Consumption records matching native resolution, not semantic acceptance: native
payload schema rejection may consume the inbox while the run errors and remains
application-unqualified. This is not a distributed transaction or an exactly-once guarantee
for arbitrary uncheckpointed side effects. Reusing the same explicit wait ID is
unsupported and detected when visible in history.

**Recovery placement limit:** `recoverOnWorker()` explicitly calls native
`runtime.sweep`, then retained human delivery and application recovery. Sweep can
execute **any registered feature inline**, and this pinned API has no run-ID
filter. This entry is only for appropriately provisioned workers, never a
lightweight coordinator. External dispatch placement for arbitrary heavy stale
runs/timers remains unresolved. No host scheduler, timer engine, store-internal
mutation or custom replay semantics are introduced to conceal that gap.
Each failed reply is isolated so application reconciliation still runs. A small
last-checked timestamp rotates bounded inbox pages before attempts, including
stale/pending/uncertain obligations; it is not an execution lease or scheduler.
Historical records remain intact, and every new attempt reconciles native history
before considering delivery. Worker and human delivery budgets must match at construction.

Run from this experiment's own frozen install boundary:

```sh
GROUPED_EVIDENCE=/absolute/task-owned/unique-run-directory pnpm run test:native:runner
```

The directory must not exist. `tests/runner/{binding,job,integration,native}.ts`
register test-owned micro definitions with constructor-injected fixtures, using
native PostgreSQL 15.20 and the installed TanStack PostgreSQL store. The suite
checks a truly paused B, A→C progress while B pauses, D blocked until B+C qualify,
fresh-process continuation with actual grouped invocation/Git/check/review
qualification, early reply, repeated event name, exact approval, conflicts/foreign/
stale targets, lost completion hook, process exit after native delivery before
inbox commit, process exit after native admission before drive (recovered by native
sweep), nonqualified/error terminal status, checkpointed pre-wait effects and native
timer sweep. It also runs
the preserved factory integration against the owned native cluster. Raw processes,
answers, histories and database files stay in private task evidence, never console
payloads or GitHub artifacts. Controlled answers are fixtures, not actual human
approval, restored original Pi sessions, hosted graph execution or production
activation. Independent review and hosted dispatch remain outside this increment.
