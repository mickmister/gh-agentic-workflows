# Independent parallel recovery qualification (Lane C)

Owning Bead **task-16a.12.7.12**; related task-16a.12.7.18, task-16a.12.7.2,
task-16a.12.7.20, task-16a.12.7.21. This preparation does not close the owning Bead.

## Status and identities

Observed preparation source base (`git rev-parse HEAD`):
`4649442fab40d0fdd9c656703e830480fcc5bf02` (cycle 2 revision of the
previous Lane C candidate; its original source base was
`412975dd1871a00e7bb9e4010847ec8b34200f2d`).
Assigned runtime/definition pin, independently:
`412975dd1871a00e7bb9e4010847ec8b34200f2d`.
The revision source head differs from the runtime pin; runtime pins are **not**
source-vector pins. The host
freezes these uncommitted Lane C files; no landed candidate hash is asserted.

**Final target acceptance: NOT QUALIFIED for every PR-01–PR-18 row.** Accepted
integrated A/B heads, actual service adapter, authorized real workflow witness
and live R2/Actions/native/effect evidence have not been supplied. Passing local
self-tests is not production-service, native-recovery, fresh-runner or cache
qualification. No dispatch, historical r3/r4 replay, provisioning or credential
setup is authorized in this preparation invocation.

## Executable preparation procedure

Use private HOME and existing CI Node **22.23.4** (npm **10.9.9** exercised).
Inspect Git-owned setup first. The existing project-environment test flake/lock at
`.github/qrspi-hosted/.test-fixtures/nix/` pins nixpkgs
`b6018f87da91d19d0ab4cf979885689b469cdd41`. It is not a reason to replace working
CI Node. No missing system tool or Nix declaration change was needed. If a later
runner lacks Node/Git, use a scoped `nix shell` pinned to that existing revision;
a child shell does not alter parent PATH. Never snapshot an unrestricted workspace.

From selected repository root, with nonzero propagation:

```sh
set -eu
node --version
git rev-parse HEAD
npm ci --prefix .github/qrspi-hosted --ignore-scripts --no-audit --no-fund
# Transitive source imports require workflow-tools' locked zod dependency.
npm ci --prefix packages/workflow-tools --ignore-scripts --no-audit --no-fund
npm run check --prefix .github/qrspi-hosted
cd .github/qrspi-hosted
node --import tsx --test \
  parallel-recovery-qualification.test.ts \
  development-retention.test.ts publication.test.ts github-cancellation.test.ts \
  result-completion.test.ts source-path-repair.test.ts \
  workspace-publication.test.ts development-integration.test.ts
```

The original preparation check exposed absent workflow-tools dependencies; its
lockfile install resolved those errors. This revision installed both locked npm
projects before checking: typecheck and the eight-file selection above exited 0;
25 tests passed, with zero failures, skips or cancellations. Installs are task-local mutable outputs, not Nix caches or
source setup edits. Fixture self-tests use actual disposable Git repositories,
bundles, subprocesses and rejecting hooks under private HOME; cleanup awaits exit
and removes directories even on assertion failures. Existing cancellation tests
also exercise loopback connection closure and TERM-resistant Git descendants.
No native fixture is used. If later verification uses native fixtures, install
the frozen Spec Kit environment and use its exact executable, not a simulated host.

## Components and boundaries

`parallel-recovery-fixtures.ts` provides immutable storage fault boundaries, real
Git fault fixtures, typed target/context interfaces, and receipt/state/effect
assertions. `parallel-recovery-qualification.test.ts` owns independent scenarios,
oracle self-tests, and explicitly opted-in final execution. Existing `localGit`
and `PublicationCommandError` contracts are used, not nonexistent A/B modules.
The local diagnostic receipt is not a fabricated S3 receipt and does not prove
that a future production Git transport retains diagnostics.

There is no replacement scheduler or simulated service acceptance implementation.
Two-client races require the **actual integrated service** in a later adapter.
Preserve Spec Kit, current ordering and the 1 implementer / 2 independent reviewers
/ 1 tester roster. Host enforces authorization/state/capabilities/effects; the
authorized agent chooses repairs. Retain phase/caller bounds and cancellation;
do not introduce feature-wide invocation/calendar/concurrency caps. CI/provider
controls capacity. Keep notifications mocked and do not provision services.

## Stable qualification matrix

Every case starts in a new isolated namespace/fresh process/client state except
explicitly retained state required by the case. S means real-component fixture
self-test; O means acceptance-oracle self-test only. Neither qualifies the target.
The exported `requiredFacts` and `requiredReceipts` are executable minimum
assertions. Inspect actual private objects behind receipts, not just adapter
booleans, mock call counts, return values or job color.

| ID | Exact action / fault | Required observations and private evidence | Preparation / final |
|---|---|---|---|
| PR-01 | Retain candidate then read bytes back before push | Hash/size receipt, exact commit/tree, ordered retention before push; 1 push | S / NOT QUALIFIED |
| PR-02 | End origin process; restore retained bundle/state into fresh repository/process | Exact commit AND tree, base/provenance, restore receipt, 0 implementations; no borrowing old object store | S / NOT QUALIFIED |
| PR-03 | Reject retention before effects | Failure receipt, 0 pushes/implementations/publications; no evaluator advance; durable counters | S / NOT QUALIFIED |
| PR-04 | Real hook/provider rejects push with secret-bearing diagnostics | Nonzero status/signal, redacted bounded identifying stderr retained privately; 1 attempt, unchanged ref | S / NOT QUALIFIED |
| PR-05 | Apply push then drop acknowledgement | Remote exact ref matches, retained intent reconciled to receipt, 1 push total; implementations and publications each 1 before AND after reconciliation, same result identity; before/after durable receipts, no replay | S / NOT QUALIFIED |
| PR-06 | Install conflicting ref before publication | Conflict, unchanged conflicting ref, 0 force pushes and successful publications; both histories retained | S / NOT QUALIFIED |
| PR-07 | TWO separately constructed service clients race identical intent/key | Same canonical receipt, 1 implementation, 1 publication; inspect both clients and durable effect counters | O / NOT QUALIFIED |
| PR-08 | Reuse key with changed payload; also change key against same bound intent | Two distinct rejection receipts (same-key/changed-payload AND changed-key/same-intent); original identity/state/receipt unchanged after EACH, durable effect count 1 before/after each, 0 extra effects | O / NOT QUALIFIED |
| PR-09 | Persist launch then lose acknowledgement/connection | Reconcile durable intent/handle, 1 launch/implementation, no blind retry; launch/reconciliation/effect receipts | O / NOT QUALIFIED |
| PR-10 | Pause old owner at write boundary; acquire authorized successor; race stale completion and cancel | Stale owner rejected, cancel durable, 0 stale effects; generation/ownership and cancel receipts | O / NOT QUALIFIED |
| PR-11 | Persist cancel intent; interrupt delivery/process; restore supported state | Durable cancel, reconciled delivery, 1 launch total, 0 active helpers; cancel/delivery/effect receipts | O / NOT QUALIFIED |
| PR-12 | Expire observation/wait while execution stays active | Timeout receipt, 0 cancellations, same handle, eventual readable result, 1 launch | O / NOT QUALIFIED |
| PR-13 | Use handle as different actor and under different workspace | Both denied, 0 leaked evidence/extra effects, scoped denial receipts without private payload leakage | O / NOT QUALIFIED |
| PR-14 | Read same result through actual CLI/service/workflow projections | Same authority/result/receipt/evidence pins, inspect all projection and private evidence references | O / NOT QUALIFIED |
| PR-15 | Submit forbidden `.env.local`; observe path/reason; correct to `.env.example` with SAME key before seal | 0 result receipts/seals/effects for invalid declaration; authority remains open; same authorized invocation/key/result identity corrects; exactly 1 seal and successful result receipt after correction, 0 task effects after seal | O / NOT QUALIFIED |
| PR-16 | Try effects after seal and uncertain persistence; later explicitly authorize fresh repair | Both old authorities denied, old results/verdicts unchanged, new invocation/result identity bound to retained state; history preserved; changed candidate freshly reviewed/tested | O / NOT QUALIFIED |
| PR-17 | Inspect actual merge commit/tree/parents/range; review/test result; verify landing | Ordered parents/accepted ancestry, two complete exact-result reviews, nonempty passing required checks, exact remote landing readback | O / NOT QUALIFIED |
| PR-18 | LATER authorized invocation performs one real workflow witness on accepted source | Authorization/output receipt, landing and native/session/performance/OTel/effect evidence inspected; no historical replay; unavailable evidence blocks acceptance | O / NOT QUALIFIED |

The PR-01/02 fixture bundle includes base history for a standalone clone.
Production incremental bundles require separately pinned base objects and a
fresh restoration proof. PR-07–16 have no simulated service qualification here;
synthetic observations test only the rejection oracle, never target acceptance.

## Later exact integrated target procedure

A fresh explicitly authorized invocation supplies an independently reviewed
adapter against accepted A/B integrated heads, and context JSON in private HOME.
Do not edit A/B sources or their verdicts to satisfy this harness. The concrete
cross-lane interface requirement is an adapter exporting:

```ts
createTarget(context: QualificationContext): Promise<QualificationTarget>
// runCase(id, context) returns { candidate, receipts:[{kind,reference}], facts }
// close() awaits cleanup of clients/helpers, also after failures
```

Use exported types and per-case fact/receipt requirements. Drive actual integrated
APIs with deterministic barriers and bounded waits; read retained state and
side-effect counters. Do not synthesize matching evidence. Each case retains an
action/fault trace. Construction must be effect-free; validate context first.
Unavailable provider/service/evidence throws a concrete blocked reason. PR-18
requires fresh explicit dispatch authorization; preparation grants none.

Context fields (pins are full 40-hex):

- `runtime`, `definition`, `sourceBase`: independent immutable identities.
  Privately record definition path/content hash, complete member source vector,
  and exact runtime executable/environment as well.
- `acceptedA`, `acceptedB`: accepted source commits, not runtime pins.
- `candidate`, `tree`, `parents`, `repository`: actual integrated result and
  read-only-inspected local checkout. Validator reads actual tree/ordered parents
  and proves sourceBase/A/B ancestry. HEAD must equal candidate; tracked changes
  (staged or unstaged) and nonignored untracked source are rejected. The final
  entrypoint also binds cwd and the loaded harness module to this checkout before
  importing/constructing the target adapter. Parent must independently inspect the full
  graph/range and receipts to establish that these heads really were accepted;
  merely naming an ancestor is not sufficient.
- `reviews`: reviewer-1 and reviewer-2, exact candidate/tree and immutable receipt.
  Inspect complete result diff and surrounding code, parents/range, even for clean
  merges. Incoming-commit-only review is insufficient.
- `verification`: exact candidate/tree, nonempty `commands: string[][]`, matching
  all-zero `exitCodes: number[]`, immutable receipt. Never turn rejected/skipped
  required checks into passes. Tester reproduces setup in its separate HOME.

After running preparation commands on the exact clean checkout, set
`INTEGRATED_REPOSITORY` to the absolute path matching context.repository (not this
preparation worktree). Do not modify source to force acceptance; a changed tree
requires fresh independent reviews/test. The command deliberately changes to that
checkout, so both harness loading and target source come from the pinned result:

```sh
set -eu
: "${INTEGRATED_REPOSITORY:?Supply the exact integrated checkout from context.repository}"
cd "$INTEGRATED_REPOSITORY/.github/qrspi-hosted"
PARALLEL_RECOVERY_CONTEXT="$HOME/integrated-context.json" \
PARALLEL_RECOVERY_ADAPTER="$HOME/accepted-target-adapter.ts" \
node --import tsx --test parallel-recovery-qualification.test.ts
```

The separately reviewed adapter must load production code from context.repository
and attest its service executable/source pins in the private evidence; a local
checkout check cannot authenticate a remote service deployment or receipt payload.
Do not mutate that checkout during qualification. Ignored dependency outputs are
not authenticated by Git cleanliness: reproduce locked setup in tester HOME and
inspect runtime/environment evidence independently. Hard-coded negative oracle
tests cover either omitted PR-08 conflict, PR-05 duplicate implementation or
publication, and PR-15 premature seal/receipt/effect, independently of the exported
requirements table. Wrong HEAD, staged/unstaged source, untracked source, wrong cwd
and a harness loaded from another checkout are also rejected by self-tests.

Baseline missing context returns 18 explicit NOT QUALIFIED rows (tested), not a
skipped final acceptance pass. Explicit final mode requires both variables and
fails nonzero on invalid context or any unqualified row. On a target failure the
runner marks remaining rows NOT QUALIFIED, stops further target effects and
awaits cleanup. It never repairs or reopens sealed invocations or retries uncertain
launch/publication. Adapter code must not infer replay permission from readback.

## Evidence, restoration and cleanup

Retain privately: case namespace, action/fault trace, runtime/definition/source
pins, candidate/tree/ordered parents/range, authorization and result identity,
intents/results/verdicts, output receipts/readbacks, before/after effect counters,
native parent/child/session links and states, command/native logs, performance,
usage/OTel, landing inspection and helper cleanup. Inspect referenced payloads;
report absent/inaccessible instrumentation. Raw native sessions, telemetry,
Git diagnostics and bundles stay private S3, never Documents or Actions artifacts.
Only authored guidance/compact evidence may use existing publication services.

Killed native RUNNING cannot resume by relabeling. Use only supported PAUSED/FAILED
restoration or a fresh explicitly authorized invocation with provenance. Pre-seal
correction stays with the authorized agent and same result key. Sealed or uncertain
persistence never regains task effects. Fresh repair preserves previous results
and verdicts and has a new identity/authorization bound to retained state. Any
changed candidate or integration merge requires fresh independent exact-result
reviews and nonempty required verification.

Await every owned process/server/client closure, inspect helper count and remove
disposable HOME data after retaining necessary private receipts. No unbounded
watcher. Never clean other worktrees, force-push, commit/publish production source
or change App credentials. Host owns freeze/delivery, reviewers/tester own their
verdicts. Source landing and native/effect evidence are separate requirements.
Green jobs, local Git success, prior incoming reviews, signed binaries and
shared-runner tests do not substitute for live or fresh-runner qualification.
