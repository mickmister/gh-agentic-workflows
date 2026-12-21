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
completion suffix. Each resulting operation is executed on the **actual** factory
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

`PauseRetry.fizz`: separate independent design-only model, 12 actions, one paused
child, independent B progress, two retries then resume. Its witness records B
**progressing while paused**, not merely a state where B had finished earlier.
It is NOT currently bound to the factory subject and cannot count as TypeScript
human-pause/retry coverage.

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
