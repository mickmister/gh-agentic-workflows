# Bounded local workflow-v2 proof (not a migration)

Merge compatibility check: positive model cases now hash DOT only when the qualified
checker emits it (large graphs may omit it). The local-recovery bridge still
requires exact graph/hash validation. Legacy `cancel-late-after-termination`, all
five local-recovery cases, and the bridge passed; private diagnostics are under
`.workflow-evidence/task-16a.12.7.22/merge-check/`. Historical qualifications below
are unchanged.

## Final offline corrections after second REVISE

These supersede the limitations of the revised-pass sections below where noted.
**No additional live inference was run or authorized.** Historical native runs
`b5cfde1b` and `a3d93030`, their exact retained runtime snapshots, and historical
outputs were not rewritten. The qualified machine lock is unchanged:
`13a1338d6bc26820337b6bfdd3f1b0a2ee3f7cb6764f097c040712974ac636d9`.

Private diagnostics:
`/var/tmp/vibe-kanban/worktrees/46e5-vd-multi-instanc/.workflow-evidence/task-16a.12.7.22/v2-final/`

### 1. Claim is bound to admission and selected checkpoint

`restore-check.ts:verifiedClaim` now requires termination evidence, exact retained
record equality, canonical `digest(inventory)` equality to BOTH recovery context
and admitted `input.resources`, and exact admitted source vector. It reads the
object selected by `recovery.checkpoint` through the actual CheckpointObjects
service, validates digest and shared `verifyCheckpoint`, derives session ID and
paths from that object, compares exact restored native/engine bytes (including
actual workspace run state mirrors), then applies settlement/resource/runtime
checks before the shared authority claim. Public native-path/session arguments
were removed. This is still a trusted-host wrapper, not a new shared service.

`claim-final-clock.log` / `claim-eynV1w/summary.json`: **nine refusals and one exact
positive claim**. Replacement inventory, changed source vector, missing/changed/
extra resources, another real normally settled session, alternate resumable
engine, substituted workspace engine, and omitted termination evidence are all
refused. Every refusal keeps authority-record bytes identical. The selected
checkpoint and historical admission are unchanged. Historical deadline elapsed
during final testing: final positive uses the service's supported injected clock
at retained observedAt+1, explicitly recorded in evidence. This does NOT claim an
expired checkpoint is eligible under today's wall clock. Earlier wall-clock
failure remains in `claim-final.log`.

### 2. Independent publication linkage and actual host fault

`publication.ts` validates drain identity/digest against active, quiesced and
published records; exact stoppedEvidence payload; checkpoint digest and shared
binding; readback identity; both claims' input version and winning output;
immutable context and owner/fence transition. The observer requires host evidence
sequence: actual process close → admission closed → call finished → drained →
quiesced → published → readback. This stream is observation only, not scheduling
or status authority. `run.ts` now records that stream for any later authorized run.

`publication-final-4.log` / `publication-MpRRG4/`: positive passes. The **actual
fault** calls real RecoveryAuthority.quiesce/publish while real serveTools.quiesce
is still waiting for its held handler. Drain finishes later. The independent
CheckpointAfterJoinAndDrain check rejects it; even a separately fabricated later
matching stoppedEvidence cannot conceal its host-order violation. This is an
explicit synthetic private generation reusing retained native entries, never a
claim that the historical native process published early. Real CAS broken-backend
mutation from the preceding correction remains separate and unchanged.

`observe.ts` also recomputes historical stoppedEvidence from actual initial result
and drain, extracts quiesced record from selected checkpoint entries, and verifies
historical publication/readback/claims. Historical evidence has no ordered stream,
so **only** final offline evidence qualifies ordering and strict authority reduction.
`bridge.ts` now requires this final evidence as an explicit additional input.
Foreign drain, bad stoppedEvidence, bad drain digest, bad selected hash and wrong
claim version are separately tested **observer-input** mutations, not mislabeled
implementation faults. Early diagnostic assertion failures remain retained in
`publication-final.log` and `publication-final-2.log`.

### 3. Checkpoint-only retry with deleted old HOME

`retry-final.ts` consumes the real gate and writes the real state service, retains
a private synthetic checkpoint through actual CheckpointObjects, deletes old HOME,
reads the selected object, and restores only environment entries into fresh private
HOME. Real `pi-launch.ts` executes with ONLY its native executable substituted by
`retry-fixture-hook.ts`; `retry-fixture-child.ts` loads the **actual retry extension**
and invokes its actual before_provider_request handler. No HTTP/provider operation
or model inference occurs. This qualifies request-gate composition, not native Pi
provider transport. Before synthetic success resets the episode, failures/start/
deadline/notBefore/retryLimit match exactly; request evidence records failures=1.
Missing state refuses in the owning host (shared launcher permits missing state
for genuinely new sessions); corrupt state refuses in real state reader; exhausted
state refuses in actual extension request gate with budget-exhausted error. None
admits a request or silently initializes zero consumption.

`retry-final.log` / `retry-RGZqCb/summary.json`: positive and all three intended
refusals passed with oldHomeAbsent=true. `run.ts` now deletes home-old with other
mutable roots and asserts its absence before checkpoint-entry retry restoration.
No historical live continuation was replayed.

### 4. Strict reduction of real tool authority

`drain.ts` now accepts explicit capabilities, records authenticated request outcomes
and post-assertActive handler entries. Old owner admits BOTH `proof_read` and
`proof_old_only`; after drain/publication/real CAS fence change, fresh owner admits
ONLY `proof_read`. Formerly allowed `proof_old_only` returns 400 before handler
entry. Stale owner is rejected by actual assertActive. `narrowingProperties` checks
strict set inclusion/reduction, all handler identities, retained-capability success,
removed-capability refusal and absence of handler execution. Unreduced/leaked
observer inputs are rejected. Both positive/fault fixture generations exercise
this in `publication-MpRRG4/`; no unrelated role labels are used as authority.

### Final commands and results

From repo root, set `P` to retained revised `proof-4kLBOn`, `E` to private v2-final,
and `PUB=$E/publication-MpRRG4/positive/evidence.json`. Each executed long command
was preceded by a concrete goal echo in the same invocation.

```sh
node --experimental-strip-types tests/conformance/workflow-v2/claim-final.ts "$P" "$E"
node --experimental-strip-types tests/conformance/workflow-v2/publication-final.ts "$P" "$E"
node --experimental-strip-types tests/conformance/workflow-v2/retry-final.ts "$P" "$E"
node --experimental-strip-types tests/conformance/workflow-v2/bridge.ts "$P" "$MODEL_RESULTS" \
 "$PUB" "$E/bridge-final-summary.json"
```

`bridge-final.log`: qualified unchanged model/graph hashes, eight independent
reachable witnesses, four intended observer-input mutation failures. Unchanged
model checker and nested lifecycle matrix were reused as requested, not rerun.
Final TS syntax and whitespace checks passed. Old restore-negative/replay command
names now route to private-copy claim matrix (require proof AND private parent);
they no longer swap any historical state. New focused code is all TypeScript;
shared runtime and machine lock are unchanged.

Engineering limits remain: host evidence and filesystem are trusted; no causal
trace refinement, distributed/fsync CAS, second physical host, portable runtime,
supervisor-SIGKILL/detached-descendant containment, arbitrary graph serialization
or unknown remote-effect reconciliation. Final code is qualified offline at these
boundaries, **not** by another final-source paid native inference run. Parent
independent review remains required; no approval or production rollout claim.

---

## Revised evidence after independent REVISE

**The first-pass sections below are historical, not corrected acceptance claims.**
No reviewer approval is claimed. Shared runtime remains read-only. Three additional
real inference turns were used; all forced-kill/fault cases were inference-free.

Corrected native run **a3d93030**: installed-ID → PAUSED → fresh process/HOME
restore → completed. Planner/continuing session
**01a25579-c300-749a-9b8b-a41026f1bab3**; independent session
**01a2557a-2cc3-751e-9e05-cd48bfee9bf2**. Historical b5cfde1b is unchanged.

Private revised evidence parent:
`/var/tmp/vibe-kanban/worktrees/46e5-vd-multi-instanc/.workflow-evidence/task-16a.12.7.22/v2-revised/`

### Enforced closure and provenance

`inventory.ts` provides `captureInventory`, `qualifyEnvironment`, and
`verifyRestored`. Before dispatch, exact admitted package/runtime inventory is
compared with `RecoveryAuthority` context digest. Before claim, restored package
and retained runtime trees must match, external dependency references must exist
and hash correctly, and the current native turn must be normally settled:

```ts
const verification = verifyRestored(root, inventory, sessionPath, session, enginePath);
const result = await recovery.claim(current, owner);
```

That composition is exported by `restore-check.ts:verifiedClaim` and used by the
final driver plus real restore-boundary faults. Missing/changed/extra resources
and mismatched settlement refuse **before CAS**, leaving the conditional record
unchanged. A positive control claims successfully. Package invocation now resolves
`$SPECKIT_WORKFLOW_DIR/scripts/invoke.ts`; its retained stub loads retained runtime
implementation at original stable paths. `PROOF_SOURCE` no longer selects mutable
source outside the admitted installation. Runtime retains hosted TS, workflow-tools
TS, and proof code; the source vector binds base commit plus actual retained bytes.

`environment.lock.json` is a **new proposed machine lock, pending parent review**,
explicitly recorded once with `inventory.ts --record-proposed-lock`; normal run
only compares, never updates it. It pins Node executable/version, Python executable,
CLI launcher/venv configuration and complete installed hosted/workflow-tools/native
site-packages inventories (ignoring native generated pycache). Symlink identities
are recorded and the actual dependency roots separately hashed. This is not the
old 22.23.4 fixture lock and not a portable runtime artifact. Immutable external
references remain required at these exact paths; availability/bytes are rechecked.

### Consumed retry budget, not reset

`retry.ts` deterministically consumes the actual `InferenceRetryGate` once without
an HTTP request, writes using actual `writeRetryState`, and restores using actual
`readRetryState`, `gate.restore`, and `writeRetryState`. Same original hashed scope,
started time, deadline, retryLimit and **failures=1** survive fresh HOME. Actual
continuation reads this state; native retry extension log records `retrying` and
`recovered`, both with failures=1. Success legitimately resets the gate afterward.
No credential values are included in authored evidence.

### Raw ownership evidence and independent observer

`claim-evidence.json` retains both outcomes/reasons, pre/post records/versions and
stale-owner refusal. One claimant wins; the other gets `CAS lock busy; reload, no
dispatch`. Exact completed planner request is readmitted **after fence change**;
`duplicate-after-fence.json` retains identical result/digest and identical dispatch
log; changed request conflicts. `observe.ts` reads actual service receipts,
claim/drain records, captures with `agent_settled`, native sessions and dispatch log.
It does not use summary constants or owner.json as property evidence.

`bridge.ts` verifies qualified model AND graph hashes, then compares raw scoped
facts to independent reachable states. `LocalRecovery.fizz` now includes an actual
old-writer attempted-and-denied transition and positive witness. Four controlled
raw-evidence mutations must fail their named observer property. In addition,
`fault-store.ts` runs actual `RecoveryAuthority` against a deliberately broken
last-writer-wins backend: baseline has one winner; mutation has two and must fail
**OneClaimWinner**. Evidence mutations qualify the observer, not all implementation
branches. No causal trace refinement or general exactly-once claim.

### Nonvacuous actual tool drain

`drain.ts` uses actual `serveTools` with authenticated local HTTP requests. A held
in-flight call passes actual current `assertActive`; disallowed name returns 400;
quiesce irreversibly closes admission; later allowed-name request returns 403;
quiesce demonstrably waits; release → call finish → drain precedes publication.
Fresh winning authority is exercised separately with the same narrow tool list.
Stale owner/fence refusal is independently retained. These are deterministic tool
service tests, **not a claim that the no-tools inference turn invoked tools**.

### Actual nested shutdown topology and supported scope

`lifecycle.ts` runs real native shell → trusted TS adapter → actual `pi-launch.ts`.
A test preload intercepts ONLY the native Pi executable spawn, replacing inference
with a deterministic partial-output child. No inference/network occurs. Final
adapter child groups are inherited, not recursively detached: the trusted outer
supervisor owns the process group, including launcher/native fixture descendants.

Observed normal inner cleanup, outer-timeout-first, SIGKILL adapter and partial
output interruption all terminate the owned tree. The group-escaping descendant
**survives**, so `assertTermination` refuses restoration; PID/start identities
allow unconditional fixture-only cleanup. A direct escaped-pipe case proves the
new bounded cleanup deadline returns **UnsupportedContainment**, rather than
waiting forever for `close`. This is trusted-supervisor/owned-process-group scope,
not qualification against detached descendants, arbitrary sinks or supervisor
SIGKILL. Shell strict mode remains no sandbox. The shell seam is qualified here
only for bounded normal output plus this explicitly supervised local topology.

### Commands/results and final-code distinction

All commands were preceded by concrete goal echoes. From repository root, with
`E` equal to the revised private parent and `P=$E/proof-4kLBOn`:

```sh
node --experimental-strip-types tests/conformance/workflow-v2/inventory.ts --record-proposed-lock
node --experimental-strip-types tests/conformance/workflow-v2/run.ts "$E"
node --experimental-strip-types tests/conformance/workflow-v2/restore-negative.ts "$P"
node --experimental-strip-types tests/conformance/workflow-v2/replay-restore.ts "$P"
node --experimental-strip-types tests/conformance/workflow-v2/lifecycle.ts "$E"
node --experimental-strip-types tests/conformance/workflow-v2/fault-store.ts "$P"
FIZZBEE_ROOT=/var/lib/vd/scripts/vk/46e5-vd-multi-instanc/fizzbee-source \
 FIZZBEE_RESULTS="$E/fizzbee" node --experimental-strip-types tests/conformance/qrspi-fizzbee/check.ts \
 local-recovery local-recovery-early-publish local-recovery-ordinary-put \
 local-recovery-generation local-recovery-stale-writer
node --experimental-strip-types tests/conformance/workflow-v2/bridge.ts "$P" "$E/fizzbee"
node --experimental-strip-types --test packages/workflow-runtime/test/inference-retry-state.test.ts \
 packages/workflow-runtime/test/inference-retry.test.ts packages/workflow-tools/test/recovery.test.ts
```

* `driver.log`, `proof-4kLBOn/`: corrected 3-turn live witness passed. Its retained
  runtime snapshot is exact execution source. Later factoring into `verifiedClaim`,
  restoring retry from checkpoint entries instead of original retained HOME, and
  dispatch-inventory assertion were added **after** those turns; no assertion that
  this final source revision was rerun with additional inference.
* `restore-negative.log`: final boundary 4 intended refusals, 1 positive claim.
* `final-restore.log`: final composed verify-before-claim at original stable paths,
  retry restored from checkpoint entries with failures=1; zero additional inference.
  The historical completed native state/session bytes were restored in `finally`.
* `lifecycle-final.log`: all five topology scenarios completed boundedly; escaped
  descendant is explicit unsupported-containment/refusal, not cleanup success.
  Earlier `lifecycle.log` had an overly narrow expected error assertion; fixture
  cleanup ran; corrected runs preserve the failure history.
* `services-tests.log`: **18/18** shared authority/retry tests passed.
* `fault-store.log`: one baseline winner, two broken-store winners, intended
  **OneClaimWinner** violation detected.
* `fizzbee/`: changed positive model and all four named mutations passed unchanged
  checker qualification; `bridge-final.log` validates raw evidence and graph hash.
* TS syntax checks and `git diff --check` passed.

Remaining boundaries: proposed lock requires parent review; no second physical
host or portable artifact; local filesystem CAS is not distributed/fsync-qualified;
no arbitrary graph/occurrence serialization, authenticated gate approval, unknown
remote effect reconciliation, production sandbox or rollout. Supervisor SIGKILL,
detached descendants and arbitrary external sinks are not contained. The fresh
runner still depends on exact original stable paths. Full causal refinement,
provider billing and broader telemetry remain out of scope.

---

## First-pass history (superseded gaps retained verbatim)

First-party executable code is TypeScript. No shared runtime changes, scheduler,
role plugin, custom YAML namespace, external writes or publication. Three real
inference turns total: planner and continuing reviewer in one conversation, plus
one independent reviewer conversation. They check arithmetic, not product quality.

## Reproduce

Node observed: **22.23.5**. This does NOT pass the older fixture's 22.23.4 lock.
Use existing installed hosted/workflow-tools dependencies at their original pins
(link `node_modules` into these two directories if absent). No npm pin changes.
The CLI is the existing Spec Kit 1.4.3 launcher hard-coded in `run.ts`/`check.ts`.
Inference must inherit the parent varlock-loaded environment; do not source or
print credentials. Use a private existing absolute output parent:

```sh
# Echo the goal in the same invocation before each long command.
echo 'Goal: execute bounded native package/session restore proof'
node --experimental-strip-types tests/conformance/workflow-v2/run.ts "$OUTPUT_PARENT"
echo 'Goal: compare deterministic native capture and cleanup negatives'
node --experimental-strip-types tests/conformance/workflow-v2/check.ts "$OUTPUT_PARENT"
echo 'Goal: test shared service refusal cases with retained native bytes'
node --experimental-strip-types tests/conformance/workflow-v2/negative.ts "$PROOF_DIR"
echo 'Goal: check recovery interleavings and named mutations'
FIZZBEE_ROOT=/var/lib/vd/scripts/vk/46e5-vd-multi-instanc/fizzbee-source \
FIZZBEE_RESULTS="$MODEL_RESULTS" node --experimental-strip-types tests/conformance/qrspi-fizzbee/check.ts \
 local-recovery local-recovery-early-publish local-recovery-ordinary-put \
 local-recovery-generation local-recovery-stale-writer
echo 'Goal: compare scoped actual observations against independent model states'
node --experimental-strip-types tests/conformance/workflow-v2/bridge.ts "$PROOF_DIR" "$MODEL_RESULTS"
echo 'Goal: run focused existing authority tests'
node --experimental-strip-types --test packages/workflow-tools/test/recovery.test.ts
```

`run.ts` is a one-shot evidence driver, not an operational CLI. It refuses to
replay an admitted unfinished turn; if interrupted during inference, inspect and
reconcile that exact session rather than invoking a new run blindly. It does not
implement automatic inference-turn recovery. All diagnostics remain local/private.

## Mechanisms

`packages/flow/workflow.yml` is installed and executed by ID `proof-flow`, calling
installed `proof-turn` with explicit scalar inputs. Child output is declared:

```yaml
outputs:
  session: {value: '{{ steps.invoke.output.data.session }}'}
# Parent continuation:
      session: '{{ steps.arbitrary-plan.output.session }}'
```

No overlay is used or needed; overlay semantics are **not qualified** here.
Companion prompt bytes are read from `SPECKIT_WORKFLOW_DIR/prompts`, retained in
the installed package and checkpoint, restored at original stable paths. The
trusted script itself is referenced through `PROOF_SOURCE`, not vendored into
this deployment package: reusable within this admitted local installation, not a
portable self-contained release. Source/dependency/CLI paths remain trusted.

`invoke.ts` calls actual `configurePi`, actual `pi-launch.ts` (with no-tools policy),
and actual `verifyNative`. Session header ID, one header only, full newline tail,
unchanged prefix on continuation, user turn, model-change `gpt-6-astra`, final
assistant stop and nonempty ordinary prose are checked. `verifyNative` is applied
to **new rows**, not the previous turn's successful stop. Captures retain errors.
No keyword approval or inferred JSON judge schema exists.

Each invocation uses actual `AdmissionAuthority` with a stable authored key and
request containing logical generation `proof-1`, model, prompt bytes and session
reference. Same digest returns retained completed result; changed digest conflicts;
unsettled retained work refuses dispatch. Per-update `Admission.generation` is
not the logical generation. `RecoveryAuthority` manages quiesce/publish/claim:

```ts
row = await recovery.publish(row, owner, 1, checkpoint);
// Independent authority objects use the same retained version:
const claims = await Promise.allSettled([freshRecovery.claim(retained, newOwner),
  otherRecovery.claim(retained, anotherOwner)]);
```

`store.ts` provides **local** conditional records using exclusive mkdir around
version-check + atomic rename. Lock contention or abandoned lock fails closed;
no lease stealing. This is not S3: existing `PrivateStore.put` is ordinary PUT
and is explicitly unsuitable as CAS. This filesystem witness assumes trustworthy
same-filesystem POSIX semantics; no fsync/power-loss durability or distributed
storage qualification is claimed.

The driver waits for public native PAUSED, with old CLI/launcher/Pi exited and
owned subprocess stdio joined. It publishes/readbacks a coherent checkpoint,
retains service records, deletes original mutable workspace/native/package paths,
restores unchanged bytes at those original paths, makes one of two claims win,
re-establishes active authority, then invokes public native resume in fresh
processes and fresh HOME. No running-status/path/tree rewriting occurs. Completed
planner work is not dispatched again; continuing reviewer extends its exact
session; independent reviewer differs. It is **one physical machine**, not two.

## Capture and lifecycle recommendation

The deterministic executable override in `check.ts` is deliberately NOT Pi-shaped
inference. Actual native prompt argv includes `-p` and no `--mode json`. JSON-looking
stdout remains a **string**, with no `output.data`. The strict shell step parses
identical bytes into `output.data.nested.value = 42`. Prefer the shell + trusted TS
adapter for this bounded declared-output/session seam; prompt capture has better
native process-group bounds but still needs a session/result bridge and explicit
parsing. This is a local recommendation, not production acceptance of shell.

Inner Pi bound: 70 seconds / 2 MB combined output; native shell timeout: 90 seconds;
outer driver bound: 110 seconds / 4 MB. `bounded.ts` discards overflow bytes, kills
owned POSIX groups, waits for close/stdio, and rejects deadline/cancellation. Tests
exercise overflow, quiet deadline, AbortSignal cancellation and a normal descendant
not live afterward (Linux zombies count as terminated, not reaped by this driver).

**Gaps:** native shell itself captures output unbounded before its timeout. The
trusted adapter bounds its child, not arbitrary authored shell. Outer-timeout-first
is not exercised; if the outer process kills the adapter before cleanup, no cleanup
guarantee follows. SIGKILL, detached/group-escaping descendants, arbitrary external
sinks and non-POSIX platforms remain uncovered. No OS sandbox/credential isolation
claim: trusted shell inherits the inference environment. No tool-admission server
is needed in these no-tools turns, so admission drain is vacuous in the vertical
slice; existing authority tests cover non-vacuous state guards, not tool shutdown.

## Independent property linkage

`LocalRecovery.fizz` separates stop request, actual join, admission drain,
checkpoint publication/readback and two pre-read/claim-CAS attempts. No fairness
or liveness claim. Bound: 16 actions, one atomic action at a time; actual concurrent
claiming is abstracted as interleaved CAS. `RecoveryReachable` requires joined,
drained, readback, fence 2. Positive result: 24 nodes / 14 unique states.

| Independent property | Actual observation/check | Negative model mutation |
| --- | --- | --- |
| `CheckpointAfterJoinAndDrain` | PAUSED subprocess closes before publish; shared service rejects active publish | `early-publish` |
| `OneClaimWinner` | two authority claimants, one winner; stale version refuses | `ordinary-put` |
| `StableLogicalGeneration` | `proof-1` request remains unchanged while fence 1 → 2 | `generation-follows-fence` |
| `StaleAuthorityDenied` | old owner/fence fails `assertActive` after claim | `stale-writer` |

`bridge.ts` reads the fresh checker graph, finds independent reachable states
matching scoped actual winner/fence facts, verifies checkpoint hash and paused
engine bytes, and requires four expected named counterexamples. This is a narrow
property connection, **not causal trace refinement**. It does not derive all
runtime transitions or validate every graph edge against a native history.
Checker source/artifact qualification remains unchanged; all hashes passed.

## Observed results and honest failed acceptance items

Private diagnostic base:
`/var/tmp/vibe-kanban/worktrees/46e5-vd-multi-instanc/.workflow-evidence/task-16a.12.7.22/v2-local/`

* `proof-C06bI3/summary.json`: native run **b5cfde1b**, PAUSED → completed.
* Planner/continuing session **01a25565-ad64-7188-a031-1e5b4ad4b44f**;
  independent **01a25565-d8f5-77a2-b764-9361e2cc14f1**. Exact session files and
  bounded child captures remain in the proof directory. No planner replay.
* `checks-VMmhl4/`: deterministic capture run **99d5d840**, completed; four
  lifecycle negatives passed.
* `recovery-tests.log`: existing shared recovery tests **8/8 pass**.
* `negative.log`: native-byte incomplete/session-mismatched/running/unknown-effect
  cases refused; context mismatch refused; same key/digest retained and changed
  digest refused. Missing resource inventory is explicitly a **host guard gap**:
  shared checkpoint schema accepts empty resource directories. The test demonstrates
  a separate inventory comparison, not existing production enforcement.
* `fizzbee/`: positive plus four named counterexamples passed; unchanged lock.
* `proof-C06bI3/bridge-summary.json`: eight independent reachable witnesses.
* `proof-Fn7prZ/`: first attempt failed before inference because native package
  installation requires `.specify/workflows` to exist. Driver now creates it.

Remaining failed acceptance items: complete portable runtime/resource closure and
admitted inventory enforcement; reinstallation of inference retry state into the
fresh HOME (old environment bytes are retained, but fresh HOME intentionally starts
new configuration); actual tool admission drain; outer-timeout-first qualification;
arbitrary graphs/nested occurrence IDs and unknown-effect reconciliation. The
proof's context digest is a local declared identity, not a full source-vector and
resource-inventory admission implementation. Native sessions and whole engine run
are retained, but no claim of portable production recovery is warranted.

Required shared-runtime follow-up for parent: add an admitted inventory manifest
at the trusted host boundary and verify exact restored bytes **before claim/tools**.
Current `decodeCheckpoint()` only checks `paths.get(root)?.kind === 'directory'`;
`RecoveryAuthority.claim()` checks native header and engine status but not package
closure or turn settlement. `verifyNative` in this adapter supplies settlement;
these checks must be composed in a future generic host, not silently attributed
to `RecoveryAuthority`. No shared runtime fix is made in this proof.
