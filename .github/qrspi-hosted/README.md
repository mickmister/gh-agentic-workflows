# Hosted workspace process

The supported execution path is **Spec Kit → pinned Pi integration**. QRSPI
provides methodology prompts and approval contracts. The TypeScript host provides
authentication, workspace restoration, scoped tools, durable admission, immutable
review pins and private execution evidence. It does not implement a second phase
engine. See [Spec Kit runtime](../qrspi-spec-kit/README.md) and
[canonical mini-workflows](../qrspi-spec-kit/MINI-WORKFLOWS.md).

## Entry points

- `qrspi-process.yml`: manual/reusable workspace invocation and authenticated
  review-response continuation. `entry.ts` invokes `workspace-main.ts` directly.
- `workspace-setup.yml`: separate scoped setup specialist, implemented through
  Spec Kit `setup.yml`. It returns an action and rationale; validation executes
  the action in a separate step without host secrets.
- `qrspi-inspect.yml`: bound GET-only inspection of existing native/execution
  evidence. Inspection never admits or replays model work.
- `qrspi-notify.yml`: notification repair only; it cannot resume model work.
- `spec-kit-pi-smoke.yml`: disposable source-editing transport smoke, not a
  production development-task dispatch target.

There is no backend selector or implicit fallback. Only schema-version 2 workspace
checkpoints explicitly marked `executionBackend: spec-kit` can resume. Historical
executions remain readable at their exact private evidence/source pins, but the
retired adapters cannot execute them. Migration is separate explicit work.

## Inputs and authority

`workspace-context` carries a native workspace handoff (or the trusted repository
seed). `workspace`, `process` and `bead` bind durable identity; `goal` supplies new
intent, `route` selects the QRSPI route template, and `response` is an exact
immutable submitted receipt. Native Beads context must include the assigned task:
publish it with the released `nugs beads sync` and use its verified handoff.

Every submitted response dispatches, including discussion. The authenticated actor,
request/form/resource pins and per-form authority must match. Submission intent
does not invent artifact approval or override the caller's source capability.
Code-change permission is a human submission option, not a form DSL field.

The current QRSPI mini-workflow entry is **source-disabled**. `allow-source-effects`
is reserved for a supported future source-capable contract; `true` currently fails
before admission. Source read, isolated worktree, command and publication helpers
remain shared infrastructure for the development workflow tracked in `task-cx3`.
They do not establish a supported source-enabled entry by themselves.

## Workspace and setup

The source-capable development entry now installs pinned Nix before Pi starts.
Agents can provision and use a missing tool through `nix shell` or `nix develop`
in the same running session/job. The independent host bootstrap remains available
when a project flake is broken. See [Nix environments and the native B2 proof](../../docs/nix-environments.md).
The development roles can inspect pinned source across declared workspace members
and combine project-owned Nix/native setup. Setup and required checks share a
role-local command HOME; the tester reproduces setup independently. Candidate-bound
setup reports retain actual limitations without claiming fresh-runner validation.
See [Project-owned setup](../../docs/project-environments.md) for tool examples and
the remaining multi-repository execution and general cache-onboarding boundaries.
This first feasibility slice does not replace the discussion workflow's composite
preparation path or qualify arbitrary agent-controlled cache publication.

The host restores exact manifest members and native Beads context. Missing,
ambiguous or incompatible bindings fail rather than select a global/latest run.
Source credentials are scoped to the selected repository; storage credentials
remain separate. Pi receives an allowlisted environment and per-session tool
socket/token, not the host's App or S3 credentials.

Preparation lets the designated orchestrator inspect/reuse/upsert a suitable setup.
If needed, it requests the separate setup workflow through the existing capability.
Setup definitions must be self-contained composites that satisfy structural checks;
the specialist cannot delegate, publish product changes or grant methodology
approvals. Setup readiness comes from the actual action outcome, not model prose.

`WorkspaceTools` provides explicit methodology/artifact/source/Beads/context
capabilities. Ordinary workers cannot delegate or approve. Canonical workers load
existing role/skill files with source provenance; no parent dialogue is inherited.
Command boundaries are cooperative capabilities, not an OS sandbox. Canonical
reviewer rounds, source development and broader isolation remain independently
qualified work; no full QRSPI completion is claimed.

## Evidence, recovery and automatic assessment

Native sessions, tool spans, live Pi events, execution chunks and error details
remain in private S3. `native-capture.ts` tails complete native JSONL rows;
`live-session.ts` exports live event records and a bound locator. Raw payloads and
source bundles never belong in Documents or Actions artifacts.

The process owns checkpoint readback and `assess-run.ts` after admitted work,
including retained-evidence assessment and compact remote findings. Its PR
notification links the next checkpoint and assessment. A normal continuation needs
neither an external monitoring agent nor a per-run publication script. Assessment
is mechanical evidence projection, not an independent reviewer or phase gate.

Admission uses read/check/PUT/readback with the documented serialization assumption,
not atomic CAS or exactly-once execution. Existing uncertain effects require
reconciliation; a green engine/job alone does not prove native success.
Cancellation stops the engine and Pi groups, archives available evidence, and
does not authorize blind replay. Hard runner loss can leave an unknown tail.

The explicit `recover-before-model`, `recover-failed-resume` and
`recover-publication` inputs cover narrow verified cases only. They retain original
admissions/evidence and must not be used for general uncertain-effects recovery.
Human-boundary continuation restores the durable workspace checkpoint, not an
orphaned engine `running` state. Native session resume is not implied.

### Receipt-backed development results

Development and review roles submit workflow-validated JSON through
`agent_result_submit`. The shared service binds the invocation/context and stores
an immutable primary record in `cycles/<cycle>/submissions/<role>.json`, verifies
readback and returns its receipt. Tagged prose is not an alternate completion path
for these roles. Historical parsers and other unmigrated callers remain separate.
Implementer submissions identify the pre-freeze context; the later frozen candidate
is recorded separately, not represented as already known at submission.

Implementation paths are checked before the result is sealed. An invalid path
returns its name and validation reason through the result tool, so the active
implementer can repair its worktree or declared paths and resubmit the same key.
Rejected validation creates no receipt and performs no Git staging or commit.
This repair uses the existing task-tool allowance and execution deadline; it is
not a new scheduler, post-seal task turn or permission to replay source effects.
Freeze retains its final path check. The exact leaf name `.env.example` is allowed
through source read/write/list and freeze; `.env`, other `.env.*`, `node_modules`,
Git metadata, traversal and out-of-workspace symlinks remain excluded.

After normal native exit without a receipt, the host reserves one result-only
follow-up on the explicit original session file. Task tools are denied by the host,
including commands, source edits, dispatch and publication. Provider-facing tool
schemas remain unchanged. The follow-up permits one submission and one schema
correction, within a 120-second local ceiling and the original execution deadline.
Missing submission after that remains pending and cannot grant approval. No test,
implementation or delivery replay is performed to repair result formatting.

This is same-run result recovery. It does not establish mutable workspace restore,
fresh-runner continuation, distributed admission, deferred interviews or full
generic-workflow migration. Evidence finalization and required-check acceptance
remain independent of a valid submitted result.

### Transient inference outages

`pi-launch.ts` configures the pinned Pi's existing agent-level retry loop. The
default is at most **eight retries** of a failed inference request, exponential
backoff starting at **15 seconds**, capped at **120 seconds**, plus up to **15
seconds of jitter**. An outage episode has a **ten-minute** deadline; the owning
workflow's earlier cancellation/deadline still applies. Provider/SDK retries stay
at zero so retry layers do not multiply. Successful assistant responses reset
the outage episode. No workflow, worker process or acknowledged tool is restarted.

The trusted `inference-retry-extension.ts` only delays Pi's next request or aborts
its budget. It does not select agents, dispatch requests, change model/provider,
alter prompts/tools, or make approval decisions. Outer transient HTTP statuses
(including `503 auth_unavailable` caused by upstream overload) are distinguished
from permanent `401`/`403`/input failures. A permanent error cannot gain retries
merely because its body mentions overload. Unknown failures are not retried by
this gate.

Exposed `Retry-After` headers (seconds or HTTP dates) and numeric `retry_after`
error-body hints set a minimum wait, with jitter added. A hint beyond the remaining
budget causes exhaustion, not an early retry. At Pi 1.5.2 the OpenAI-completions
adapter exposes response headers through its extension hook only on successful
HTTP responses. Error-body hint handling is qualified on that route; **header-only
error hints are not yet available to this extension** and require an upstream
provider-hook improvement. The longer default backoff still applies without hints.

Trusted hosts can tighten the numeric limits through `WORKFLOW_INFERENCE_RETRY`:
`maxRetries`, `baseDelayMs`, `maxDelayMs`, `jitterMs`, `budgetMs`. The variable is
not workflow input and cannot raise the compiled ceilings. Per-session private
`inference-retry-policy.json` and `inference-retry.jsonl` retain effective limits,
waiting/retrying/recovered/exhausted/cancelled/non-retryable observations without
request bodies, headers or raw errors; original failures remain in native history.
These observations do not attest billing or successful source delivery.

The launcher and extension validate a private `inference-retry-state-<scope>.json`
before inference. Its host-derived scope binds the endpoint, selected model and
credential domain without retaining credential text. Atomic local replacement,
filesystem flush and readback preserve episode start/deadline, retry count, server
cooldown and the original retry ceiling across process restarts in that native
directory. A restarted process cannot widen an ongoing episode by relaxing policy;
successful inference resets the episode. Corrupt state, backward clocks and failed
persistence fail closed. This file must travel with the exact native checkpoint;
local retention does not establish remote checkpoint publication or restore.

This is live-session resilience, not a distributed provider circuit breaker or
automatic cross-job restore. After exhaustion or runner loss, retain the candidate,
completed verdicts and native evidence for exact-phase recovery under task
`task-16a.12.7.20`; do not readmit an old process or rerun implementation/delivery.

No evidence-fed deferred exit-interview agent is invoked on the current Spec Kit
path. That capability remains tracked in `task-7na.1`; the removed historical pilot
is not a fallback implementation.

## Frozen toolchain and checks

The npm lock pins published nugs **0.1.8**, Pi **1.5.2** and all registry integrity
hashes. `../nugs-toolchain.lock.json` additionally binds native nugs integrity.
Node **22.23.4**, uv **0.13.7**, Python **3.12.16** and the frozen Spec Kit lock
are explicit in Actions. Third-party Spec Kit owns its Python runtime; all new
first-party orchestration remains TypeScript. The production review CLI is checked
out at the exact SHA declared in the process and runtime CI workflows.

```sh
# From the repository root:
npm ci --prefix .github/qrspi-hosted --ignore-scripts --no-audit --no-fund
uv sync --project .github/qrspi-spec-kit --frozen --python 3.12.16 --no-dev
npm run check --prefix .github/qrspi-hosted
npm test --prefix .github/qrspi-hosted
```

Real pinned-engine tests use synthetic inference and actual scoped tools/native
capture. Some production protocol checks need `GITHUB_ULTIMATE_ROOT` pointing to
the compatible dependency checkout; CI provisions its pinned revision. Local tests
are not human-review, live-inference or whole-system FizzBee conformance evidence.

## Candidate preservation and fresh repair (lane A)

`Development.freeze()` now requires the host's private `read` capability. It
retains and reads back `cycles/<cycle>/candidate-bundle.json` **before** the
candidate-publication intent/push, including when `publishCandidate` is false.
Retention failure blocks publication; a failed freeze cannot be replayed. The
compact `candidate-retention.json` and progress `candidateRetention` contain the
reference, object digest, candidate and execution identity. Invocation failure
retains that recovery reference independently of inference/report authorship.

The exported `CandidateClosure` format in `candidate-retention.ts` is:

- `schemaVersion: 1`, `format: "git-bundle-v2"`;
- `repository`, exact `base` and `candidate`, `executionId`, `sourceVector` (the
  captured workspace `Member[]`, not the runtime definition SHA);
- `sha256` of bundle bytes and canonical `bundleBase64`.

The private object is immutable through the existing create-only save boundary;
its readback and whole-object digest bind metadata and bytes. The bundle includes
**full ancestry**, not a delta requiring an independently fetched base. Existing
8 MB bundle / 32 MB private-object bounds remain. Large histories fail closed,
not by substituting another candidate. `materializeCandidate(closure, emptyRepo,
privateScratch)` verifies digest, bundle, exact commit and base ancestry before
detached checkout. Never publish bundles through Documents or Actions artifacts.

`GitHub` accepts a third constructor argument `(diagnostic, signal) => Promise`.
Development wires this to private `git-diagnostics/<id>.json`. Records retain
status/signal, byte counts and bounded (32,000-character) stdout/stderr tails;
known host/minted tokens and authorization/header forms are redacted **before**
truncation/persistence. Transport output retains the existing 8 MB per-stream
ceiling, 180-second transport deadline and process-group cancellation. Evidence
writes receive a separate 30-second cancellation signal. Public transport errors
contain only a diagnostic identity/status, never raw stderr. No text classifier
infers credentials, scope or methodology from Git prose.

`observeCandidatePublication(github, directory, originalIntent, signal)` performs
only `ls-remote` for the retained exact repository/branch/commit. It returns
`verified`, `conflict` or `uncertain`. A positive exact match can settle the
original effect journal through its existing authority. Missing/inaccessible
observations **do not** authorize another push or a replacement implementation.

### Recovery-boundary contract for the parent / lane B

`development-invocation.ts` re-exports
`prepareRepair(input: RepairInput, context: RepairContext): Promise<RepairAuthorization>`,
`consumeRepair(authorization, context)` and `withRepairInvocation(authorization, context, run)`.
It prepares, but **does not dispatch**, a fresh invocation. There is no YAML
stage, scheduler, result unsealing or native RUNNING-state restoration.

`RepairInput` binds original execution admission ID, failed occurrence, stable
repair key, authenticated actor/workspace and exact private references named
`candidate`, `source`, `context`, `environment`, `result`, `failure`.
`RepairContext` supplies the existing `AdmissionAuthority` / `RecoveryAuthority`,
authenticated actor/workspace, live owner/fence, cancellation signal and a trusted
`inspect(input)` capability. Inspection must read/verify those exact objects and
return their references, context/environment/source-vector/candidate digests,
explicit allowed task capabilities, stopped-writer evidence, repair permission,
and effect state (`known-unsent`, `reconciled`, `unknown`, `conflict`). Unknown or
conflicting effects deny preparation. Source/effect interpretation remains with
the authorized agent and trusted caller; the seam does not classify diagnostics.
The caller must have stopped/joined the original writer and closed tool admission.

The seam pins the original generation across inspection and admission and
revalidates ownership/cancellation after admission. The retained provenance includes
that generation, owner and fence. Identical unconsumed requests converge; changed
intent conflicts. An admission is **not executable authorization by itself**.
`consumeRepair(authorization, context)` verifies the exact retained authorization,
re-inspects evidence, then conditionally claims the original generation and marks
the fresh admission attempted. Only one claim succeeds. A cancellation/owner change
between writes denies usable authority; a failed or uncertain claim is not retried
as execution. `withRepairInvocation(authorization, context, run)` consumes and
scopes that guard around the existing runtime. `Development` checks the guard at
each implementer tool, including result submission, against exact `area.operation`
capabilities (for example `files.read`, `files.write`, `execute.run`, `result.submit`).
The guard rechecks both original and repair records. Tool admission already passed
before cancellation still requires the caller's existing stop/join cancellation
boundary; these conditional records do not terminate subprocesses. The host must
use this consumption boundary, not launch from the preparation object alone.
The original sealed result/verdicts remain history. Changed source must produce a
new candidate and fresh independent review/test.

**Integration requirement:** lane B must bind authenticated host inspection,
conditional admission storage, source-effect reconciliation and fresh execution to
this seam. PrivateStore's check-before-PUT is not an atomic `ConditionalRecords`
implementation and must not be passed as one. No production dispatch/recovery route
is silently added here. The native witness exercises the seam with conditional
in-memory authority, isolated real Git and actual pinned Spec Kit/Pi plus loopback
synthetic inference: exact retained context/environment/source/failure/result objects
are digest- and execution-checked (missing/tampered references deny preparation);
first publication fails after sealing; a new invocation reads
the restored candidate and concrete retained failure through a consumed,
capability-guarded invocation, repairs and seals a different result,
then obtains fresh reviewer-1/reviewer-2/tester observations. It is not live GitHub
acceptance, cross-job private-S3 recovery or independent deployment qualification.

### Lane A operator checks and known fixture mismatch

Use the frozen toolchain commands above, plus
`npm ci --prefix packages/workflow-tools --ignore-scripts --no-audit --no-fund`
for the existing shared authority package's lock-pinned `zod` dependency. No source
setup migration is required. Optional source search used task-local
`nix shell github:NixOS/nixpkgs/b6018f87da91d19d0ab4cf979885689b469cdd41#ripgrep --command rg ...`.
This does not install a project toolchain or qualify a fresh runner.

Run the owned `candidate-retention`, `github-diagnostics`, `repair-invocation` and
`repair-invocation-native` tests with the pinned executable, as well as the existing
permissions/cancellation/result-completion/source-path-repair/development-delivery
checks. `WORKFLOW_SPECIFY="$PWD/.github/qrspi-spec-kit/.venv/bin/specify"` selects it.
The existing **unowned** `development-retention.test.ts` fixture asserts that a
published candidate has *no* private bundle and supplies no readback capability;
that contradicts the new retention requirement. Parent must update that fixture
to supply `development.readResult` and expect retention on both publication modes.
It is intentionally not weakened or edited outside this lane. The owned retention
tests cover save/readback failures, rejected publication and lost acknowledgements.

Cycle-2 revision base: `d5aed2b065ecc17df64d3b9cf5254288372dd258`, not the
runtime/definition pin `412975dd1871a00e7bb9e4010847ec8b34200f2d`.
Known-host credential redaction includes `API_KEY` names (including
`INFERENCE_API_KEY`); the real-Git rejection fixture checks unlabeled raw,
URL-encoded, base64 and minted-header variants before private persistence.

### Cycle-3 bounded revision and cross-lane blocker

Actual revision base: `2125692ae68f6178219dcfd98fab3698b6c917b6`; the
runtime/definition pin remains separate. This lane cannot edit
`development-retention.test.ts` under its current ownership. Its authorized owner
must assign `development.readResult = async key => objects.get(key)` before
freeze, replace the no-bundle expectation with verified private closure retention
in **both** publication modes, and retain all intent/cancellation/lost-response/
publication-readback/receipt failure and no-replay/evaluator-order assertions.
Do not relax `Development.freeze` or exclude the fixture from CI. This remains a
blocking handoff requirement, not a repaired or approved candidate.

The owned `candidate-retention.test.ts` now exercises those publication faults as
independent tests, so one failure cannot hide subsequent cases. It also tests
tampered private readback, checks private readback and original intent precede
push, rejects evidence overwrite/force push, prevents evaluator admission after
failure, and checks exact original remote commits survive lost observations.

Cycle-3 verification used existing CI-native Node 22.23.4 / uv 0.13.7 with the
unchanged npm and frozen uv locks (Python 3.12.16, Spec Kit commit
`980b3d027f4bd7958c35f97f618d854b41320e3f`, Pi 1.5.2). Both npm dependency
installs, frozen uv sync and hosted typechecking succeeded. The final selection including
the existing retention regression and native variants returned **56 passed, 1 failed**
(exit 1, none skipped/cancelled): that fixture still fails with
`Candidate retention requires durable readback capability` before its later cases.
Native result-completion, source-path-repair and the actual repair-native witness
passed in that broader selection.
No live GitHub acceptance, cross-job S3 recovery, full CI or independent fresh-runner
qualification was performed. Synthetic inference uses unverified compatibility
model metadata defaults. No setup declarations or authority boundaries changed.


### Cycle-4 bounded revision: missing readback is fail-closed

Actual source revision base: `dcec0dadbaaa0671dbe2252af64a128c001ccc6b`,
not the runtime/definition pin. All three cycle-3 evaluators identified the same
unowned fixture blocker described above. Ownership has not expanded: the parent
must authorize that fixture's owner to apply the readback/retention correction.
This revision does not repair CI compatibility or weaken mandatory retention.

The owned retention matrix now includes an explicit absent-readback capability
case. It requires the concrete failure, zero pushes, no publication intent, no
evaluator admission and no repeated freeze, while preserving the frozen identity.
This protects the production requirement rather than accommodating an obsolete
fixture. The exact exported repair contract and closure format remain as documented
in the recovery-boundary section above; lane B integration is still outstanding.

Cycle-4 checks used CI-native Node 22.23.4 and uv 0.13.7, both lock-pinned npm
installs and frozen uv sync (Python 3.12.16, pinned Spec Kit/Pi). Hosted typechecking
passed after correcting a test assertion's TypeScript overload. The required
selection including all three native witnesses and the unowned retention fixture
returned **57 passed, 1 failed**, exit 1, none skipped/cancelled. The sole failure
remains `development-retention.test.ts:49`: missing durable readback, before its
later loop cases. No live GitHub acceptance, cross-job private-S3 recovery, full CI
or independent fresh-runner qualification was performed. Synthetic inference still
uses unverified compatibility model metadata defaults. Setup declarations and
production authority boundaries are unchanged.

### Cycle-5 handoff: fixture-owner action is still required

Source revision base: `a106b5e6d3a74e85238f7cdf95556281d174c4d5`.
The runtime pin is not this source pin. No implementation or authority change is
needed to accommodate the obsolete fixture. The required edit remains outside
lane A's owned paths. The parent must authorize the owner of
`development-retention.test.ts` to make these changes before another acceptance
attempt:

1. Set `development.readResult = async key => objects.get(key)` after constructing
   `Development` and before calling `freeze`.
2. Replace the assertion that publication leaves no `candidate-bundle.json` with
   assertions that both publication modes retain a closure for the exact candidate
   and a matching `candidate-retention.json` reference/digest. Verify private
   readback completes before the push, not just that a map entry exists.
3. Keep the entire intent/cancellation/lost-response/publication-readback/receipt
   matrix, evaluator-order checks and prohibition on repeated publication. Do not
   skip the fixture or relax the production readback requirement.

Cycle-5 verification reproduced the blocker, rather than treating prior evidence
as a new pass. Both `npm ci` commands (hosted and workflow-tools), frozen uv sync
with Python 3.12.16 and hosted `npm run check` passed. The 12-file targeted selection
ran with `WORKFLOW_SPECIFY` pointing at the newly synced pinned executable and
`node --experimental-strip-types --test --test-concurrency=1`: **57 passed,
1 failed**, exit 1, none skipped/cancelled. The sole failure is still
`development-retention.test.ts:49`, at the required readback guard in
`development.ts:387`; its later loop cases did not run. The owned 14 retention
cases, diagnostics/cancellation, repair unit/native, permissions, result-completion
unit/native, source-path-repair unit/native and delivery checks passed.

Tooling was already available at CI-native Node 22.23.4 and uv 0.13.7; existing npm
and uv locks were reused without setup declaration changes or ad-hoc tool installs.
The native witnesses used Spec Kit `980b3d027f4bd7958c35f97f618d854b41320e3f`
and Pi 1.5.2 with loopback synthetic inference. Compatibility model metadata remains
unverified. No live GitHub acceptance, cross-job S3 recovery, full CI or independent
fresh-runner qualification was performed. The lane-B binding requirements and
exported repair/closure contracts above remain unchanged. This handoff does not
approve the candidate or close the owning Bead.

### Cycle-6 ownership-blocked verification

Actual source base: `b6a72678fd475d6724e4277dc2bfc8c34e27012c`, separate
from runtime pin `412975dd1871a00e7bb9e4010847ec8b34200f2d`.
The cycle-5 independent findings remain unresolved: the assigned owned-file list
still excludes `development-retention.test.ts`. No production workaround, fixture
exclusion or out-of-lane edit was made. **Parent action is required before another
acceptance attempt:** authorize that fixture's owner to apply the three cycle-5
handoff changes above, then freeze and independently review/test the resulting
candidate. Repeating this lane with unchanged ownership cannot fix that blocker.

Cycle-6 actually ran both lock-pinned npm installs, frozen uv sync with Python
3.12.16 and hosted typechecking; all succeeded. The same 12-file targeted selection
ran with the synced `WORKFLOW_SPECIFY` executable and Node's strip-types test
runner, concurrency 1: **57 passed, 1 failed**, exit 1, none skipped/cancelled.
The sole failure is `development-retention.test.ts:49` at the mandatory durable
readback guard (`development.ts:387`); subsequent cases in that fixture did not
execute. The owned retention, diagnostics and repair tests, including the native
Spec Kit/Pi repair witness, and existing permissions, cancellation, delivery,
result-completion and source-path-repair tests (including native variants) passed.

Setup reused CI-native Node 22.23.4 / uv 0.13.7, existing npm/uv locks, Spec Kit
`980b3d027f4bd7958c35f97f618d854b41320e3f` and Pi 1.5.2. No setup declaration
changed or ad-hoc tool installation was needed. Test logs stayed in private HOME
and host command evidence, not publication services. Synthetic model metadata
remains unverified. Live GitHub acceptance, cross-job S3 recovery, full CI and
independent fresh-runner qualification were not exercised. Lane-B production
binding and the repair/closure contracts documented above remain unchanged.
This documentation-only revision does not resolve the CI regression or constitute
approval, delivery or closure of the owning Bead.
