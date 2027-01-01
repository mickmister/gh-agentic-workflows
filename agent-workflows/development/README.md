# Callable bounded development

Methodology ID: `implement-review-test`. Owner: `task-cx3`; delivery/review: `task-16a.7`.
Spec Kit owns the six-cycle-per-round repair loop, the bounded destination-integration
loop, and the configured reviewer/tester parallel fan-out.
The thin TypeScript integration supplies shared source/session/evidence mechanics;
there is no alternate execution backend or custom scheduling loop.

## Execution budget

Development, local review, workspace turns and review authors use a six-hour
outer execution ceiling. The Actions job ceiling includes setup and finalization,
so it can expire before a host-local timer. Native prompt YAML specifies 21600
seconds explicitly: the pinned Spec Kit engine uses 300 seconds if it is omitted
and rejects zero. Native step ceilings do not extend the enclosing budget.

Ordinary development and workspace commands inherit their owning execution's
cancellation/deadline. Omit `seconds` for normal work; positive `seconds` selects
an intentional shorter command deadline, and zero also inherits. Standalone
source-command callers without this authority retain their 1800-second default.
Trusted host callers can select a shorter outer `timeoutMs`, including fault
tests. Cancellation still terminates owned process groups and invalidates unfinished
approvals. Engine evidence records the selected host deadline and deadline failures
name the layer that expired.

Cancellation and deadlines remain active through native and development
finalization. A late failure invalidates provisional success. Private native or
engine evidence permits only an explicit same-invocation success-to-failure
correction, with the prior record's digest retained. The storage write uses the
existing best-effort expected-version check and readback; it is not atomic CAS.
Uncertain failed archive writes are not retried.

Before publication, development finalizes approval-bearing role evidence and
persists a candidate-bound publication barrier. The owning cancellation signal
is checked after asynchronous preparation and durable intent storage, and again
before Git/API writes. Cancellation before a write leaves its retained intent
without permission to retry it. The enclosing engine/control receipt necessarily
finishes after publication. If that later finalization fails, the execution is
uncertain; `finalization-failure.json` retains any known delivery and points to
the effect journals. It does not claim that a verified push was prevented or
authorize replay. A completed source write cannot be undone by a later error.
The production invocation keeps this failure boundary through review publication,
result/admission persistence and final evidence closure. Its distinct
`invocation-finalization-failure.json` supersedes provisional result/admission
completion, preserves known delivery and marks current progress uncertain.
Deferred analysis uses that current status rather than an older successful
result contract. Cleanup errors do not replace the original failure.

The native integration loop permits two destination-integration rounds, with up
to six repair cycles per round (eighteen candidate cycles including the initial
round). Review/inspection evidence and status projections support that total;
the per-round repair ceiling is six. Historical four-cycle records remain readable
with their original twelve-cycle total. Review-only evaluates one exact candidate.

Returned command tails (32 KB per stream) are a view of full private logs. The
tail's `truncated` flag does not terminate a command. Evidence/output retention
bounds can terminate execution and remain enforced. Model context/output metadata
is a separate configuration concern. Set trusted `WORKFLOW_MODEL_METADATA` to a
JSON map keyed by exact model ID, with `contextWindow`, `maxTokens` and `reasoning`
for each selected model. Values are operator assertions, not discovered provider
capabilities. Missing profiles retain compatibility defaults (128000/12000/false)
with an explicit warning and `compatibility-default-unverified` provenance. Each
Pi launch retains its selected definition and provenance in `model-policy.json`.
This policy does not establish provider limits or increase them by guesswork.

## Pre-review Git retention

Set `publishCandidate: true` for new workspace-bound source assignments, including
schema-v2 auto delivery. Freeze commits the candidate, stores a candidate-bound
publication intent, pushes its run-owned branch without force, and verifies the
exact remote SHA before reviewers can be allocated. The configured repository URL
is authoritative; a worker-changed `origin` cannot redirect the push. The owning
cancellation signal reaches authentication and Git publication. Intent persistence,
push, readback or receipt failure stops freeze and review; the same failed freeze
cannot publish again. Inspect the retained intent and remote branch read-only.

Git authentication passes cancellation through installation/token API requests.
Git runs asynchronously in an owned process group: cancellation sends termination,
escalates to a kill after five seconds, and waits for child closure. The existing
180-second Git transport and 8 MB per-stream output bounds remain separate from
the workflow budget. Cancellation or transport failure never retries a push.

Verified Git retention replaces the mandatory S3 source bundle on this explicit
path. Existing requests that omit or disable publication retain the historical
bundle path. `candidate-publication-intent.json` and `candidate-publication.json`
under the candidate cycle retain branch identity and readback proof and are
available to review authors. This is source retention, not candidate acceptance
or destination delivery. Rejected, exhausted or uncertain candidates remain in
Git; automatic task-branch deletion is not implemented here. Raw execution/native
evidence remains private S3. Historical admitted requests must not be replayed.

## Contract

`development-process.yml` supports `workflow_dispatch` and `workflow_call`.
Inputs are `workspace`, optional `workspace-context`, `request` JSON,
`allow-source-effects` (must be explicitly true for work), and `operation`
(`run` or GET-only `inspect`). Generic authority requires a freshly verified
GitHub write/maintain/admin repository role and operator-owned
`WORKFLOW_OPERATION_POLICY` workspace/member/source/effect grants. Missing policy
fails closed; methodology reviewer lists grant no generic execution authority. Ordinary workers still relay
dispatch to their designated parent; this entry does not grant recursive delegation.

### Standalone request (version 2)

This is the browser Pi/on-demand path. It accepts work and acceptance criteria,
without a Bead ID, Dolt server, native collection restore or caller command arrays.

```json
{
  "schemaVersion": 2,
  "thread": "conversation-id",
  "process": "stable-request-id",
  "member": "app",
  "task": "A bounded source change",
  "acceptanceCriteria": ["Observable required behavior"]
}
```

Optional taskRef is metadata only: {system,workspace,id}. Its workspace must match;
the host neither reads the task nor creates a tracker record. Include required task
content in the assignment. Version 2 rejects bead/setupCommands/testCommands and
unknown fields. The implementer reuses source-owned setup. The independent tester
selects required checks from source/CI/acceptance criteria and declares a nonempty
command set through verification/run. Every declared check must complete and pass,
and all three candidate-bound approvals remain required. No-check approval fails.
Optional `delivery:"pull-request"` selects a PR even when direct fast-forward is
possible. Default `auto` non-force updates the configured branch only after acceptance and
destination integration. Explicit PR mode never merges the PR. Destination
divergence in either mode requires a fresh implementer and new independent gates.
The legacy version-2 `publishCandidate` flag is optional and no longer publishes
unapproved per-cycle branches. Version-1 candidate publication retains its explicit
historical behavior.

No source commit is required from the caller. At startup the workflow fetches the
latest remote commit of every configured workspace repository branch, retains that
source vector, and gives the implementer/evaluators the captured target base. Later
branch advances do not change the running execution. Manifest membership records
branches, not observed local commits or detached modes. CI checks out each member's
configured branch at its captured remote head. Historical version-2 requests that
included baseCommit remain inspectable with their original identity and evidence;
new standalone runs reject that obsolete field before admission. Ordinary Pi launch
does not expose it. An old manifest observation never selects the
base of a new unpinned request.

Explicit workspace-context is {schema_version:2,workspace,workspace_ref,engagement}.
If omitted, the repository's existing trusted seed supplies only those identity
fields; native collection/checkpoint fields are discarded, not restored or used.
The requested workspace must match that configured identity. This is not automatic
onboarding of arbitrary workspace names. Optional engine-commit pins the intended
workflow source: a branch move before dispatch fails before source work.

Version 2 bindings include schemaVersion, workspace/workspace_ref, thread and
process; reports use threads/<thread>/development/<process>.md. Legacy binding
digests and old report addresses retain their exact meaning. A report's terminal
Result contract JSON contains bound run/attempt, candidate, required-check result
and three approvals so consumers do not infer acceptance from a green Actions run.

### Historical native request (version 1)

The existing explicit native/command-based path remains readable and callable:

```json
{
  "schemaVersion": 1,
  "process": "unique-development-process",
  "bead": "task-example",
  "member": "app",
  "baseCommit": "FULL_40_CHARACTER_COMMIT",
  "task": "A concrete bounded coding assignment, including relevant paths",
  "acceptanceCriteria": ["Observable behavior required by this assignment"],
  "testCommands": [["npm", "test"]],
  "setupCommands": [["npm", "ci", "--ignore-scripts"]],
  "publishCandidate": false
}
```

Replace the example base with an exact commit from the declared member's configured
branch history. Native handoff context must contain the owning Bead. The host
restores the declared workspace, verifies the Bead and base, and records the source
vector. It never chooses an arbitrary repository or newest workflow execution.

Setup commands are caller-declared argv arrays. They run with sanitized HOME/env
in each implementer/tester worktree, so mutable dependencies/build outputs are not
shared with evaluators. Reuse existing project CI/setup knowledge when composing
them. This entry does not automatically author or promote a new setup recipe.
The separate `workspace-setup.yml` specialist remains available to prepare one.

## Dispatch

From the designated parent, using the repository's current supported integration
ref (or an explicitly selected installed source revision):

```sh
gh workflow run development-process.yml \
  --repo mickmister/gh-agentic-workflows \
  --ref vk/46e5-vd-multi-instanc \
  -f workspace=BOUND_WORKSPACE \
  -f request="$(<request.json)" \
  -F allow-source-effects=true
```

For another workflow, call
`mickmister/gh-agentic-workflows/.github/workflows/development-process.yml@EXACT_SHA`,
pass the same inputs and explicit named secrets from the contract. Callers must
have access to the configured workspace storage and selected source member. No
model, App or S3 credentials are passed to command tools. Pi receives only its
inference credentials and role-scoped tool socket. Boundaries are cooperative,
not an OS sandbox for hostile repository code.

## Candidate and approval rules

1. The implementer works in a private worktree and returns explicit changed paths.
2. The host commits/fixes the candidate and retains an incremental Git bundle in
   private S3. If authorized, it also publishes a cycle-specific candidate branch.
3. Two independent read-only reviewers and one tester inspect that exact commit
   in three distinct worktrees/sessions, through native Spec Kit parallel fan-out.
4. Each must return an explicit candidate-bound `approve` or `reject`, with summary
   and findings. Missing/stale/malformed receipts cannot become approval.
5. All three must approve and all required verification commands must actually
   succeed. Passing tests alone is not the tester's approval.
6. On rejection, the next implementer receives findings and starts from the prior
   candidate. Stop early on unanimous approval; initial plus three retries means
   **at most four total cycles**. Exhaustion retains the candidate and findings and
   fails the Actions work step. Native/transport uncertainty stops without replay.

After acceptance the host verifies the clean, exact candidate and delivers a
non-force update to the configured branch or publishes that candidate and creates
a PR. No rebase or unchecked merge is introduced during delivery. A moved branch
or uncertain write never authorizes a force push or blind retry. Intent precedes
effects; remote readback confirms delivery. Unknown effects remain blocked and
can only be reconciled read-only. An unchanged candidate does not invent a commit.
The selected simple methodology does not claim QRSPI phase approval.


### Destination integration

The production `development.yml` wraps the existing repair/evaluation loop in a
three-pass Spec Kit loop: initial acceptance plus at most **two integration rounds**.
After acceptance it fetches the configured destination and pins `FETCH_HEAD`.
If that SHA is not an ancestor, the host records a round intent and prepares a
`--no-commit --no-ff` merge in a fresh implementer worktree. Clean textual merges
still require implementer inspection. Conflicts remain unresolved for that role;
there is no ours/theirs strategy, rebase, session-resume claim or integration role.
The handoff includes accepted SHA, destination, prior session linkage, assignment,
criteria, prior reviews/checks and conflict paths. The host freezes a two-parent
result, retains its source bundle, then runs every configured independent evaluator
again. Historical approvals do not approve a new SHA. Each integration round has
its own bounded four-attempt repair budget. Local review-only execution is unchanged.

Destination is fetched again inside delivery. Movement in that read/write window
returns to the YAML integration budget or blocks at exhaustion. A race after that
read is additionally guarded by Git's non-force update; an unconfirmed write stops
without rerouting or replay. Candidate/round-specific effect journals precede writes;
retained intents reconcile read-only. Historical journal addresses remain readable.
PrivateStore is not atomic CAS and this does not claim exactly-once publication.
No candidate/task branch is deleted on rejection, cancellation or uncertainty.
Round handoffs/candidates/sessions live under private `integration/`; progress and
the existing result/report contract include integration and destination pins.

Local evidence is not hosted qualification. `development-integration.test.ts` uses
real repositories/bare remotes for clean/conflicted merge preparation, ancestry,
non-force rejection and retention. `development.test.ts` invokes locked Spec Kit/Pi
with synthetic inference through the production control path, including fresh
handoff/new-SHA gates and two-round exhaustion. Set
`DEVELOPMENT_TEST_EVIDENCE_HOME` to a private absolute path to retain full per-mode
engine, session, command and evaluation JSON evidence (never an Actions artifact).
A later exact-pin hosted conflict-repair run is still required. Synthetic
regressions cover integration cancellation, failed late finalization, removal of
the original session directory, cancellation during delivery preparation and
post-publication uncertainty. Fresh mode does not attempt original-session
continuation. These local faults do not establish hosted qualification.

## Prompt delivery and deferred analysis

Pi stdout rows have a separate 3,000,000-byte allowance; ordinary native file/row
limits remain 2,000,000 bytes. Private `pi` events with source `capture` record
per-type high-water marks and 75%/90% threshold counts. Oversized stdout rows are
streamed as base64 parts of at most 64,000 raw bytes, followed by a manifest with
source/byte offset, observed bytes, SHA-256, retained bytes and full/partial coverage.
Retention is capped at 8,000,000 bytes per oversized row, within the existing
execution/spool budgets. A violation still blocks successful settlement; raising
the stdout allowance does not relax acceptance or whole-session archive limits.

Validated worker answers are saved at `cycles/<cycle>/results/<role>.json` before
stdout/whole-session finalization. These are not accepted evaluation receipts.
`capture/` and `capture-failure/` records identify export health. Failed evidence
does not leave a finished role marked running, and cannot approve delivery.
Review-author drafts are saved before archival. Deep analysis resolves missing
successful native archives to `interrupted/` archives and can inspect compact
results and capture records. Raw oversized payload parts stay in private evidence,
never Documents or Actions artifacts.

The execution-bound delivery report records the repository, captured `baseCommit`,
exact delivered `candidate` and individual commits in that range. At most 1,000
commits are listed; `commitsPartial` marks a larger history while preserving the
exact base/head. Consumers use this immutable mapping to inspect source CI by the
delivered SHA, separately from the development run and current workspace heads.
No candidate or branch is changed while gathering this attribution.

The development job invokes a bounded, source-disabled Spec Kit/Pi review-author
after source delivery. That CI agent writes changes and initial analysis from
the actual assignment, checks and scoped evidence. The host validates and publishes
an execution-owned document-only review-request without a Bead. The review and
delivery links become available with deeper analysis explicitly pending.

A dependent analysis job, including after ordinary development failure, invokes
the same pinned Spec Kit engine with an evidence-reader role. It decodes retained
native sessions/tool outcomes/usage/OTLP and authors the semantic exit interview
as an enrichment of the delivery review. Unanswered reviews receive an immutable
new revision. Responded revisions retain their answers and receive a linked
successor containing changes and analysis together. Whole-run cancellation may
prevent analysis; incomplete exports or coverage must remain explicit. Analysis
failure does not erase previously verified delivery.

Cross-job handoffs and raw evidence use private S3. No Actions artifacts or
external monitoring author are required. Reusable callers must permit the workflow's
`contents:read` and `checks:write` permissions. The latter emits compact observed
progress through an execution-bound neutral GitHub check, not methodology approval.

## Results, evidence and UI projection

Reusable outputs: `status`, `candidate`, `result_reference` and `report_url`.
Results and progress use `development/<binding-digest>/` under the existing private
runtime store. The result binds workspace/thread, process, execution, cycle,
candidate and distinct evaluator receipts. Native JSONL, incremental source bundles,
live Pi records, host tool/session OTLP and command logs stay private.

The fast path verifies source and publication receipts without waiting for full
native/OTLP analysis. The analysis job performs that assessment and publishes the
CI-agent-authored enrichment. `operation=inspect` reads retained native/execution/OTLP evidence
without model execution or writes. Reusing an existing process for `run` is refused,
including after a partial failure; do not use Actions rerun to retry uncertain work.

`progress.json` exposes methodology, identity, status, cycle/maxCycles, currentStep,
nextStep, role allocation/completion, current candidate, evaluation receipts and
prior cycle results. Compact projection adds separate delivery and analysis states
and revision-pinned review links. Accepted means candidate approvals/checks; delivered
requires verified source publication and an available initial review. The overall
Actions run can remain active while analysis runs. Neither implies QRSPI approval.

User requirement `task-clh`: a multi-step human-in-the-loop UI must show where the
user is and the expected next step, with actions to continue the same workflow or
start a distinct new thread/workflow while preserving history. The selector and
authenticated human continuation adapter are separate UI delivery; this backend
does not advertise those controls or silently route feedback through QRSPI.

## Verification

From the repository root after frozen npm/Spec Kit installation:

```sh
pnpm run check
node --experimental-strip-types --test development.test.ts
```

These tests run the actual pinned engine/Pi against synthetic inference. They
check real source commits/bundles, three simultaneous evaluators, candidate receipts,
retry/early acceptance and exhaustion. They are not live inference or full-system
FizzBee conformance. Hosted live-task acceptance is recorded separately in Beads.
