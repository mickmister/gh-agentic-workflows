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

The experiment now pins the immutable maintained release described below.
Actions/Fly graph activation, native session restoration and production source
delivery remain unqualified. The sections below describe the earlier protocol model.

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

Direct dependencies and all three logical-name overrides use exact assets from
[immutable release recovery-0.0.6-recovery.3](https://github.com/mickmister-agent/workflow/releases/tag/recovery-0.0.6-recovery.3),
source `675c9d1480771cf74104b20d1518bf9efa42d46e` in `mickmister-agent/workflow`.
The base URL is `https://github.com/mickmister-agent/workflow/releases/download/recovery-0.0.6-recovery.3/`:

| Logical package | Archive | SHA256 |
| --- | --- | --- |
| `@tanstack/workflow-core` | `workflow-core-0.0.5.tgz` | `e996adfb651e23caadee2f083479227acc0d53cc070349e342805365d1fdb98f` |
| `@tanstack/workflow-runtime` | `workflow-runtime-0.0.4-recovery.3.tgz` | `f9420a459280355b2c7c59e9cf37739d83ca738df1bb4af2d32aec0983d6479d` |
| `@tanstack/workflow-store-drizzle-postgres` | `workflow-store-drizzle-postgres-0.0.6-recovery.3.tgz` | `25474fd29697e7a8c4db4632cf0c8c724d00b89efb4c1cf7a2b1fac953fb0ad6` |

The release manifest SHA256 is
`f254e1f8ac18575512027e86fa6686cd6863a4f7ef190e80b7354b3685af0db7`.
`vendor/*.tgz` remain historical experimental archives from source
`30511ade64f4239127f5443680a0cb3420e8ee66` plus the reviewed 19-file working tree;
they are not active dependency resolutions. Existing logical names/APIs, SDK
`3.922.0`, scoped opslog SDK override and unrelated direct pins are unchanged.
The workspace permits exotic subdependencies specifically because pnpm otherwise
rejects URL overrides of sibling package dependencies; frozen lock integrity and
the qualification verifier bind their actual bytes.

Manually dispatch `.github/workflows/recovery-adoption.yml` against the exact app
commit to qualify adoption. It uses Node `22.23.5`, pnpm `12.18.0`, frozen root and
experiment installs, full typecheck, the existing protocol test, direct native
PostgreSQL runner integration (23 scenarios, 43 fresh workers), factory integration
(30 checks) and four lifecycle contracts. It does not use the machine-PG15 native
wrappers or change definitions/schemas. Qualification checks public archive bytes,
manifest/source identity, lock integrity, installed compiled versions and nested
consumer-local resolution. The separately pinned maintained helper checkout owns
PostgreSQL start/stop and safe sealing; app `GITHUB_SHA` remains capture identity.
Both root and experiment installs use `--frozen-lockfile --ignore-scripts`, matching
the repository's maintained CI policy: preserve lock integrity and skip dependency
lifecycle scripts without adding build approvals or relaxing root package policy.

Only the final retention step receives existing `S3_CACHE_*` storage configuration.
It seals the two owned runner-temp roots only after always-run producer cleanup
and the separate native PostgreSQL shutdown, and performs
one create-only PUT (`maxAttempts: 1`), then exact GET/hash/length verification.
The key is the supplied prefix plus
`task-16a.12.7.22.10.9.5/<run>/<attempt>/native-evidence.json.gz`.
An empty prefix is valid and introduces no leading slash. Absolute and dot-segment
prefixes are refused. The operation-directory entry, sealed bytes, exclusive intent
and their directory entries are fsynced before PUT; any persistence failure blocks
PUT. The original intent stays immutable; verified readback creates a separate
flushed acknowledgement. Repeated operations refuse rather than overwrite.
No uncertain write is replayed; the parent
must reconcile the exact object read-only. Raw logs/process/database proof stay
private, never Actions artifacts. Failed stop excludes raw database files and
blocks qualification; failed tests are retained when sealing/storage are available.
Install and qualification stages use Linux owned sessions/process groups, not
immediate-child-only timeouts. Private per-stage facts record exit code, signal,
timeout, interruption, launch failure, group identity and cleanup result, without
arguments, environment or exception text. On success, failure, timeout, SIGTERM or
SIGINT they bound TERM/KILL waits (one second each) and check /proc for remaining
live group members. Zombies have no writer resources and do not block quiescence.
The always-run cleanup rechecks registered groups before PostgreSQL stop; sealing
requires a positive quiescence record and no live registered producer. Unknown
admission/identity, failed inspection or surviving writers block sealing entirely;
a stopped database alone never establishes complete logs. These bounds may prevent
complete evidence, rather than claim it. Native PostgreSQL retains its own separate
owned stop protocol. Supervision assumes the inspected child code retains its
inherited process group/session; it is not a sandbox for malicious daemon escape.
Hard supervisor SIGKILL, host/runner loss and Actions cancellation grace exhaustion
cannot guarantee cleanup or retention; no complete snapshot is claimed in those
cases. A later always step may reconcile registered owned groups but never a
missing launch identity, and never signals unrelated groups.
Runner cancellation, missing checkout/bootstrap/SDK dependencies, unsafe entries,
missing storage configuration or uncertain retention can prevent capture. They
are blockers, not successful qualification; always steps cannot survive runner loss.
Operation metadata/sealed bytes stay outside capture roots; no environment or
account credentials are captured. Hosted proof and independent review are still
required. These controlled fixtures do not qualify live inference, full hosted
worker dispatch, human ingress, Fly activation or original Pi-session restoration.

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
