# Goal coordination: first SQL-replacement model (M8a)

This is an **executable design model**, not an R2 adapter, production store,
parallel workflow history, or evidence of implementation conformance. Source
baseline: `7f00ff420dc4c94060b32418d074c0fb9af04972`.
Product execution remains native TanStack; Spec Kit is the bootstrap scheduler,
and the parent owns planning/review. No model/provider, database or network is
needed to run these checks.

## Proposed durable boundary and source mapping

Replace SQL goal coordination with one conditionally replaced **goal object**
containing revision, wake, handled, retained plan/pass operation identities,
immutable unit bindings, execution generations and qualified-result references.
Large immutable evidence blobs can be written first: they are not authoritative
until their reference is published in this object. Orphan cleanup is separate.
This model abstracts those bytes and identity validation, not a second history.

Grounding in `../../src/grouped-goal/store.ts`:

- `openPass` retains a key derived from `[goal, revision, wake]` before planning;
  `accept` checks both `row.revision !== pass.expected` and
  `row.wake !== pass.wake`, and sets `handled = pass.wake` in its SQL transaction.
  `OpenPass` and `Accept` are separate model actions, with an opaque version fence.
  A failed fence requires a fresh read/revalidation, not overwriting current state.
- `markAttempted` persists an execution scope whose generation is `view.revision`.
  `MarkAttempted` independently admits children A and B. `AdvanceExecution` is a
  bounded projection of `advanceExecution`: an accepted later revision can fence
  an old executor only before its result is retained. Immutable units are assumed.
- `retainQualified` verifies authority outside the transaction, **rechecks execution
  scope inside it**, deduplicates retained results, and commits result plus
  `wake=wake+1` together. `ReadQualified` is separate from `PublishQualified`;
  publication checks object version and generation. No atomic multi-key operation
  or external qualification callback is hidden in that action.
- `due` selects `wake > handled`. `NewWakeRemainsDue` independently checks that
  a snapshot missing a child result cannot render the goal not due.
- `dispatches`/`assertReady` require qualified prerequisites. `Join` is the bounded
  two-input readiness projection, not a third execution or a TanStack replay.

`../../src/grouped-goal/contracts.ts` defines `ExecutionScope`,
`qualifiedResultSchema` and `validatePlan`. The model assumes exact source/task,
actor/workspace/binding/authority, catalog and immutable plan validation already
passed. It checks only generation fencing and coordination, not evidence truth,
hash correctness, authority signatures, or schema conformance.

A single atomic publication can retain a result reference and increase wake.
Reads are **not** combined with writes: stale versions are rejected. Parent
acceptance likewise compares the version read by `OpenPass`; it cannot clear a
newer wake. The SQL store's locks/transactions are the existing mechanism, not
proof that an object-store implementation meets these assumptions.

## Run with installed dependencies

From `experiments/remote-composition-protocol`, set `PRIVATE` to the assigned
private evidence directory and `FIZZBEE_ROOT` to the existing pinned
`task-0r5z/m0b/fizzbee-v0.5.4-linux_x86` directory. Never put output in the repo.

```sh
echo 'Goal: run installed typecheck independently'
node_modules/.bin/tsc --noEmit

echo 'Goal: run sequential bounded goal checks and causal mutation oracles'
MODEL_TOOL_ROOT="$FIZZBEE_ROOT" MODEL_PROOF="$PRIVATE/final" \
  node_modules/.bin/tsx --test --test-concurrency=1 model/goal/goal.test.ts

# Or run just one native check:
echo 'Goal: check one specific reachable stale-pass counterexample'
node_modules/.bin/tsx model/goal/check.ts "$FIZZBEE_ROOT" "$PRIVATE/single" stale-pass
```

From the repository root, run `node --experimental-strip-types
scripts/lint-padding.mts` for the root unstaged padding policy. No install or
package lifecycle script is needed.

`check.ts` reuses `../check.ts:qualify` and the complete existing toolchain lock
(v0.5.4, upstream `579328a5778169d5bda37b1c9fb95c4f5d28621e`). Each case
checks integrity before execution. It retains exact native invocation, exit
status, model copy/config, logs and hashes privately. Upstream may exit zero on
an invariant failure: acceptance requires the named invariant banner and a
native counterexample, not exit status alone. Positive acceptance requires the
completed-success banner. Native timeouts are command supervision, not a product
runtime limit. Large positive graphs are emitted as protobuf; DOT omission is
not a checker failure.

## Checks and actual outcome

Final run: six tests passed, zero skipped/failed, 72.26 seconds. Positive native
exploration: **2,838 unique states**, 16-action bound, two children, at most one
accepted repair (revision 1 → 2), generations 1 or 2. The checker satisfies three
existential witnesses: completion with duplicate/interruption/lost acknowledgment,
B qualified before A is admitted, and generation-2 repair qualification. These
are bounded reachability claims, not fairness or temporal liveness.

Five **model** mutations produced five actual native counterexample traces:

| Mutation | Specific change | Required failure | Trace transitions* |
| --- | --- | --- | ---: |
| `split-result-wake` | Publish result first; `FinishSplitWake` is a separate write | `ResultWakeTogether` | 5 |
| `stale-pass` | Drop pass wake/version fence; mark current wake handled using old coverage | `NewWakeRemainsDue` | 7 |
| `duplicate-wake` | Retry increments wake for already retained result | `ResultWakeTogether` | 8 |
| `unfenced-generation` | Repair omits version fence and publisher omits generation check | `GenerationBound` | 8 |
| `premature-join` | Remove both qualified-input requirements | `JoinQualified` | 1 |

\* Native error-graph transitions include choice nodes; not product API calls.
The split trace ends with a retained result and wake still 1: death between writes
makes this permanent. Its later wake action cannot repair the unsafe prefix.
The stale-pass trace observes a newer result after the pass read, then accepts
old coverage while setting handled to current wake. These are causal witnesses,
not invented example traces. Tests inspect native error-graph states for these
specific causes; they do not reimplement a transition reducer. The generation
mutation is intentionally a two-part fencing failure; dropping only one check
would remain protected by the other. An independent reviewer should verify this
specificity and the source mapping; no independent review was launched here.

Private raw evidence: `task-0r5z/wave3/m8a/final/` with per-case summaries and
counterexamples, `final-tests.log/.exit`, `typecheck.log/.exit`, and
`padding.log/.exit`. Installed typecheck exited 0; root padding lint selected two
new TypeScript files and reported zero warnings/errors. Initial diagnostic runs
remain private (an initial harness wrongly required DOT for a large successful
model, and initially matched the upstream failure-banner format incorrectly);
only the final complete run is counted above.

## Assumptions, failure and limits

- One linearizable single-key conditional replacement with durable successful
  writes is assumed. No torn object, ABA version reuse, counter overflow, eventual
  reads, listing/recovery index, deletion, lease, or provider behavior is qualified.
- Pre-publication interruption abandons the read with no durable change. Successful
  publication may lose its acknowledgment; recovery rereads and duplicate delivery
  is a no-op. Children are not rerun on uncertain side effects. The model does not
  track client knowledge or qualify exactly-once execution. Result references
  stand for immutable, already durable qualified evidence, not arbitrary outputs.
- Failures, pause and cancellation are not successful qualified results and do
  not satisfy joins. They can leave `wake > handled` without eventual progress.
  Terminal failure/cancellation wake publication, terminal races, authority
  revocation and repair side-effect fencing need additional protocol models.
- Only one in-flight result publisher is represented; other durable actions can
  intervene between its read and write. Two independent children and both result
  orders are explored, but two simultaneous publisher read buffers, multiple
  planners/processes, unbounded retries/goals, operation-intent conflicts and
  retained-pass persistence/recovery are not fully modeled. Plan operation keys,
  rejected stale passes and failed CAS are abstracted, not replay-conformance tests.
- The original `Goal.fizz` does **not** establish cross-goal uniqueness. The next
  bounded reservation design below addresses that model gap without claiming
  production implementation conformance or complete SQL replacement.

Quint is deliberately skipped: this small increment reuses the pinned, already
integrity-qualified native FizzBee checker and its real counterexample artifacts.
A second notation would add translation work without closing reservation or
implementation-conformance gaps. No Quint execution or comparative proof is claimed.
No later interviews, live model work, heavy factory replay or production migration
is included in this main outcome.

## Next increment: immutable workspace/task reservations

Original reservation baseline `4f8a460a192482e74ccea2738c4582abeb209ce0`;
reconciliation correction baseline `4174056edb952e945569c99f34c233133cf9a30e`.
`Reservations.fizz` is a separate executable design model, not a change to the
adapter, GoalStore, or native TanStack execution. Parent planning/review and
Spec Kit bootstrap scheduling retain their existing roles.

### Proposed protocol and actual SQL grounding

`GoalStore.migrate` declares `gg_bindings` primary key `(workspace,task)`, NOT
`(workspace,task,revision)`. `accept` inserts each task binding then reads it back
and rejects unless **goal, unit and revision all match**. The SQL transaction
rolls all bindings back on any conflict. `validatePlanSubmission` in `contracts.ts`
rejects stale task revisions, duplicate coverage and changed retained units.
`markAttempted` requires an actual retained unit in the accepted goal view;
merely seeing a task binding is not execution authority.

Proposed replacement: one create-if-absent conditional record per canonical
`(workspace, task)` containing immutable `(goal, unit, taskRevision)`. Its key
must exclude revision, so a new revision cannot evade an existing owner. A
successful record is never deleted, transferred, or expired in this increment.
After an uncertain response, read it and compare the **entire identity**: exact
match is idempotent success; any different goal, unit or revision is conflict.
This is reservation metadata, not a second mutable workflow history.

Reserve each task independently, reconcile every required exact binding, then
conditionally publish the actual goal plan against its read plan version. Only
that publication authorizes dispatch. No multi-key write is atomic: `Reserve`
writes one task record, `Reconcile` reads one, `PublishGoal` writes one goal, and
`Dispatch` records the execution observation. Immutability makes sequential
ownership reads safe against intervening transfer; goal snapshot freshness is
checked separately. Published goal bytes, accepted plan, immutable unit and task
identities are abstracted by finite tokens here, not implemented persistence.

Goal A requires shared task T plus extra task U; B requires T. Three reservation
slots represent `(W,T)`, `(W,U)`, `(otherW,T)`. B uses the first or third key,
depending on the configuration. Each Reserve loses its ACK deliberately, so
publication requires actual exact-identity reconciliation. Death after reserving
U clears A's local confirmations but leaves the durable reservation intact;
recovery must reread. A changed plan snapshot cannot publish even when it owns
all tasks. Reservations do not imply an actually published goal.

### Reproduction and retained results

From the experiment directory, use the same pinned `FIZZBEE_ROOT` as above and
set `PRIVATE` to the assigned private `task-0r5z/wave3/reconcile-m8a` directory:

```sh
echo 'Goal: strictly check all goal model TypeScript with installed compiler'
node_modules/.bin/tsc --noEmit -p model/goal/tsconfig.json

echo 'Goal: run reservation checks serially and inspect native counterexamples'
MODEL_TOOL_ROOT="$FIZZBEE_ROOT" MODEL_PROOF="$PRIVATE/final" \
  node_modules/.bin/tsx --test --test-concurrency=1 model/goal/reservations.test.ts
```

`tsconfig.json` explicitly includes all goal model TypeScript with `strict: true`
and `noEmit`; this avoids relying on the experiment config to include model files.
`reservation-check.ts` reuses the existing complete pinned tool integrity check
before each invocation. It retains command arguments, exit records, model/config
copies, hashes, logs, and native error graphs privately. Named invariant failure
is mandatory for each mutation; exit zero alone never qualifies a failure.
`reservations.test.ts` inspects actual native witness states for the specific
causal fault, not an independently handwritten transition reducer.

Corrected final results: **8 tests passed**, zero failed/skipped, 98.59 seconds. Strict
installed typecheck separately exited 0. Root padding lint separately exited 0,
selected the two new TypeScript files and found zero warnings/errors; no fixes
were needed. Positive cases completed with all assertions and existential
witnesses satisfied:

| Configuration | Unique states | Meaning |
| --- | ---: | --- |
| Same workspace, same task revision | 374 | Competing goals cannot both publish |
| Same workspace, conflicting revision | 374 | Revision change cannot create a second owner |
| Different workspaces | 464 | Both goals can publish and execute independently |

Positive witnesses include exact reconciliation followed by execution, a separate
`ExactRetrySuccess` witness comparing the accepted identity to the durable record,
`ConflictingRetryRejected` with no confirmation or accepted identity, death and
recovery followed by execution, stranded unpublished partial reservation with the
other task reservation explicitly absent (`PartialUnavailable`),
competing-owner rejection with a published winner, stale snapshot blocked even
with all reservations confirmed, and both workspaces executing. The competition
witness is intentionally inapplicable in the separate-workspace configuration;
workspace independence requires actual execution of both there.

| Negative mutation | Named native invariant | Error-graph transitions* |
| --- | --- | ---: |
| Independent goal writes omit ownership gate | `PublishedOwnsAll` | 4 |
| Pending reservation treated as dispatch authority | `PublishedBeforeExecution` | 6 |
| Different identity accepted after lost ACK | `ExactReconciliation` | 7 |
| Stale plan bypasses publication version check | `FreshAdmission` | 15 |
| Timeout deletes dead owner's partial reservation | `ImmutableReservations` | 6 |

\* Includes native choice nodes, not API-call counts. In particular the independent
writes control fails at the **first unowned publication**, earlier than duplicate
publication; the positive `NoDuplicateOwner` assertion also checks both published
goals cannot share a workspace/task. The pending-dispatch trace has U reserved,
T absent and A unpublished. The corrected conflicting-ACK trace retains
`[A,unit10,rev1]` but **grants confirmation** to `[A,unit11,rev1]` through
`Reconcile`, with rejected=false. The stale trace owns/confirms both tasks yet
admits a snapshot older than the current plan. These controls mutate model
behavior, not product code; no actual adapter conformance run is claimed.

The prior independent review found the original conflicting-ACK control invalid:
its separate `ConflictingRetry` action set a failure flag without traversing the
confirmation path. That original qualification claim is superseded, not counted
as a valid mismatch witness. The correction removes that action and flag. Exact,
changed-unit and changed-revision retries now select an identity inside the same
`Reconcile` decision. The mutation weakens that actual comparison to goal-only
matching, then uses the normal confirmation assignment and stores `accepted`.
`ExactReconciliation` compares every confirmed identity with its durable record,
without inspecting mutation flags. The TypeScript negative oracle requires actual
confirmation, mismatched accepted bytes, the original durable record, an earlier
unconfirmed state and a native `Reconcile` path. It cannot pass on a failure flag.
Parent-owned independent re-review of this correction is still pending; this
session did not launch another reviewer or claim independence for its self-check.

Exact verification commands are retained in `verification-commands.txt`; logs and
exit records are `strict-typecheck.*`, `final-tests.*`, and `padding.*`. Native
artifacts are under `final/reservations/<case>/` in the fresh `reconcile-m8a`
directory. Prior runs remain under `scope-m8a`; only the corrected final run above
is counted for this revision.

### Safety and availability limits

Bound: two goals, two tasks, up to two workspaces, one unit per goal, two task
revision tokens, one stale plan change, 12 actions, sequential atomic individual
record operations. Safety is bounded exploration, not an unbounded proof.
Reads and conditional creates are distinct operations, but absent-read/CAS races
are abstracted by create-if-absent (only an absent record can change). Writes are
assumed linearizable, durable, canonical-keyed, non-torn and immune to ABA.
No cloud/provider behavior is measured.

Partial acquisition is deliberately **not SQL rollback equivalent**: an owner
can die holding U, never publish, and permanently block reuse. Two multi-task
goals can strand disjoint subsets; no progress/fairness guarantee is made.
Cancellation or failure cannot release reservations. Explicit reconciliation may
resume the exact original identity or report conflict/unavailability; it may not
invent success, silently transfer, or rerun uncertain effects. A safe release,
migration, garbage collection or new task-revision owner requires a separately
reviewed protocol; none is claimed here. Timeout deletion is explicitly rejected.

The record immutability invariant detects deletion or transfer; the production
API preventing those operations is still unimplemented. Confirmations are now
checked against actual accepted identities in this model, but trusted read
integrity and exact goal intent/source/schema/authority validation,
serialization/auth, published-goal ACK recovery, listing/index recovery, multiple
units, unbounded clients, execution side effects and real R2 errors remain outside
this model. No mutable reservation status or parallel workflow history is added.
The reservation model and earlier wake model are not composed into a combined
state machine or checked against a running implementation. Quint remains skipped:
reusing the pinned native checker yields reachable fault witnesses without a
second notation, install or translation claim. This is the main model outcome;
no later interview, live agent, network, database or heavy replay is included.
