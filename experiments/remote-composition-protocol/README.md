# Remote composition protocol — executable vertical model, not acceptance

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
