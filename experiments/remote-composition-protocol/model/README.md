# Native FizzBee → TypeScript factory checks

This is **bounded sequential, coarse-operation transition conformance**, not the
`fizzbee-mbt-server`, a generic TypeScript MBT SDK, or concurrent linearizability.
The official MBT quickstart currently documents Go. This lane instead implements
the explicitly allowed checked-transition-graph alternative with no Go adapter.

```sh
# From this experiment; all arguments are explicit absolute paths.
echo 'Goal: check native protocol models, then replay generated traces over actual factory'
FACTORY_EVIDENCE="$PRIVATE/subject-facts" timeout 480 \
  node --import ./node_modules/tsx/dist/loader.mjs model/bridge.ts \
  "$PWD/src/factory/model-subject.ts" "$FIZZBEE_ROOT" "$PRIVATE/replay" \
  "$FACTORY_CONTRACT_JSON"
node --import ./node_modules/tsx/dist/loader.mjs model/self-test.ts \
  "$PRIVATE/replay/checked" "$FIZZBEE_ROOT"
```

`check.ts TOOL_ROOT PRIVATE_OUTPUT` can independently check just the models.
`MODEL_SUBJECT_WAIT_MS` optionally waits a bounded interval for the subject file;
it does not assert another writer has settled. The parent must join/review the
factory writer's sourceSettled marker before treating a run as final integration.

## What is actually linked

`check.ts` verifies pinned native binary/wrapper/parser/runfiles before executing
FizzBee; it requires completed success banners or the intended named failure.
All model copies, ASTs, graphs and logs go to the explicit private output path.
`bridge.ts` regenerates rather than trusting old results; it validates model,
lock and graph hashes. `graph.ts` strictly parses every native DOT node/edge,
finds the initial node and generates shortest prefixes to every edge plus a
completion suffix. Each RemoteProtocol operation is executed on the **actual** factory
JSON-lines CLI and its actual TanStack runtime/store/Devframe subprocess path.
Every observed state must equal the expected **next node of that labelled edge**;
there is no independent handwritten TypeScript transition reducer or search for
an unrelated final witness. All graph edges and all five selected actions must
execute. Snapshots and close/reset are bridge lifecycle commands, not model edges.

The implementation-negative control enables `drop-early-result` scenario data in
actual `src/factory/job.ts`, suppressing B's delivery to a matching parent wait.
The same generated trace must fail at `GraphTransition:deliverReturns`; snapshots
are neither rewritten nor forged. The product files are not edited by this lane.

## Bounds and limits

`RemoteProtocol.fizz`: one parent, two successful children, 14 actions, one atomic
coarse drive at a time, no implicit crashes. Fan-in is sequential A then B; B may
finish before A is awaited. Notification uses a stable sink key and loses its
first acknowledgement: the factory's built-in two-attempt retry is one coarse
`retryNotification` operation. Parent paused means actual runtime paused, including
join and notify waits, **not human pause**. Terminal retained outcomes remain
available after consumption. No assertion of remote production authority,
network partitions, distributed exactly-once, permanent failure recovery, or
fine-grained durable-step trace refinement follows from this projection.

`PauseRetry.fizz`: separate native path in `pause-subject.ts`, 12-action bound,
one human-paused A, independent B progress, two retries then resume. The combined
bridge invokes `pause-bridge.ts` after the unchanged RemoteProtocol replay and
lost-result control. Native DOT parsing/edge-cover generation is shared, with
explicit initial/completion predicates and the stricter 12-action bound.

A is an installed TanStack Workflow with three real signal waits: two human retry
decisions each run a durable step returning `{ failed: true }`, then a final human
resume completes A. These are bounded application-level failed attempts, **not**
exceptions, automatic retry/backoff, or successful agent work. `PauseA` while
already paused is idempotent. B is a separate native run and can finish before,
during or after A's wait. Its durable output records whether A was paused when B
actually progressed; the witness cannot be satisfied merely by B finishing early.
Projection reads native run status, output and STEP_FINISHED events, with no
handwritten model reducer. Each generated trace owns a fresh PGlite PostgreSQL
store; all native histories and unmodified observations are retained privately.
This path uses the installed runtime and PostgreSQL-compatible store, but not the
factory CLI, Devframe, child transport, or the local-runner UI.

The implementation-negative control injects an unwanted actual native signal wait
inside B when A is paused. The same generated trace must fail specifically at
`PauseGraphTransition:ProgressB`. Acceptance requires B unfinished, no recorded
progress while paused, A still paused, and the entire projection identical to the
expected pre-ProgressB state (including attempts, A completion and resume fields).
It additionally requires native A and B paused statuses plus B's actual
`incorrect-global-resume` signal wait and matching SIGNAL_AWAITED event. An
unrelated mismatch or missing native wait evidence fails qualification rather
than counting as a successful negative control. The focused regression checks
these cases against facts from an actual mutated native execution.
No observations are rewritten. Every native edge
(including repeated PauseA and early B completion) must execute on the positive
subject. No R2 or alternate persistence path is introduced.

Focused qualification (installed tools, no network):

```sh
MODEL_TOOL_ROOT="$FIZZBEE_ROOT" MODEL_PROOF="$PRIVATE/proof" \
  node_modules/.bin/tsx --test tests/factory/model-pause.test.ts
node_modules/.bin/tsc --noEmit
```

### Factory bootstrap qualification (M0c wave 2)

Private evidence is retained under `task-0r5z/wave2/m0c/proof/` in the parent's
`.workflow-evidence`. The earlier `task-0r5z/m0c/proof/diagnostic-bridge.log`
failed before replay: alive fork, empty output, failed fetch after 16.3 seconds.
The new `startup-diagnostic.log` reproduces that failure with stage timestamps:
imports completed but PGlite was still initializing; the underlying fetch cause
was `ECONNREFUSED` on loopback, not a failed remote asset fetch. A separately
supervised cold fork (`observe-*/startup.log`) became healthy at about 19.8
seconds (6.8 seconds imports, 12.5 seconds PGlite initialization). This was a
false readiness failure, not evidence of a broken database.

`store-server.ts` now emits import/database/schema/listen stages and fatal nested
error details. `FactorySubject` waits for an IPC `store-ready` message sent only
after schema initialization and successful listening, then probes the real calls
table and reads the unchanged native snapshot. The server binds port zero and
returns the OS-assigned port, removing the reserve/release race. No database,
workflow runtime, projection check, or persistence implementation is replaced.
There is no new product initialization deadline: the bridge's existing per-command
90-second supervision (or the invoking command's supervision) bounds hangs.
Direct callers must provide their own supervision. Early child exit/error rejects
readiness with captured stages rather than being swallowed.

`startup-test-final.log` covers a real isolated fork with a test-only 16-second preload
(past the old poll budget), usable schema/HTTP after its readiness message, an
actual FactorySubject reset, and nested loopback connection-refusal diagnostics.
`combined-final.log`, `combined-final/result.json` and
`combined-final/pause-replay/result.json` record a successful **complete combined**
post-lint run (the earlier `combined/` run also passed): RemoteProtocol 9 states, 12/12
edges, 5 traces, 29 actions; PauseRetry 14 states, 25/25 edges, 14 traces. Both
original implementation controls reject at their required transitions:
`GraphTransition:deliverReturns` and `PauseGraphTransition:ProgressB`.
`combined/checked/` retains all seven native model checks. `pause-test.log`
separately qualifies the stricter pause oracle; `integration.log` retains the
original factory integration results. All command exit codes are retained beside
logs; these runs use installed tools, real forks, and PGlite, not external PostgreSQL.
The old failed attempts remain private evidence and are not counted as completed
traces. No later interviews or live agent executions are part of this outcome.

From the experiment directory, additional focused bootstrap qualification:

```sh
echo 'Goal: test cold fork readiness and nested connection-refusal diagnostics'
MODEL_PROOF="$PRIVATE/proof" node_modules/.bin/tsx --test --test-concurrency=1 \
  tests/factory/startup.test.ts
```

No fairness assumptions or temporal liveness claims are made by either new model.
Existential completion witnesses and generated terminating test suffixes establish
bounded reachability only. Mutation controls separately reject lost results,
premature fan-in, duplicate notifications, missing completion witness, and global
pause. First-party orchestration is TypeScript; Python in the published native
parser belongs to upstream. No Docker, live services/models, Bazel builds or Go
module downloads are used.

## Prior reuse

The workspace `tests/conformance/qrspi-fizzbee` supplied native wrapper usage,
private outputs and crucial banner/named-property checks (upstream can exit zero
on failures). Its QRSPI-specific Parallel/MiniWorkflow/EvaluatorLoop authority
rules and LocalRecovery CAS/generation assumptions are not remote protocol rules.
Ephemeral and OrdinaryPut inform honest crash/ordinary-PUT limits but are not
newly qualified here. `workflow-v2/bridge.ts` is explicitly final-witness/property
matching; this bridge instead checks causal labelled edge sequences throughout.
The old `Qualification.fizz` contains bare temporal `assertion` syntax rejected by
the newly published v0.5.4 parser; no claim is made that this new binary qualifies
the historical suite or its historical missing source artifact.
