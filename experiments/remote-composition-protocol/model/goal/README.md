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
- **Cross-goal task-revision uniqueness is NOT established.** SQL `accept` inserts
  into `gg_bindings`, whose primary key is `(workspace, task)` (stronger than
  `(workspace, task, revision)`), then verifies goal/unit/revision ownership.
  Separate goal CAS objects cannot enforce that constraint. A separate durable
  per-workspace/task reservation protocol must bind owner goal/unit and exact task
  revision, handle competing goals, retry/lost ACK, partial multi-task acquisition,
  cancellation/release and stale-owner fencing before plan admission. Do not claim
  SQL replacement is complete or ship acceptance until that protocol is designed
  and checked. No atomic transaction across those keys is assumed here.

Quint is deliberately skipped: this small increment reuses the pinned, already
integrity-qualified native FizzBee checker and its real counterexample artifacts.
A second notation would add translation work without closing reservation or
implementation-conformance gaps. No Quint execution or comparative proof is claimed.
No later interviews, live model work, heavy factory replay or production migration
is included in this main outcome.
