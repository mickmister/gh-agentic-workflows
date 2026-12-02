# Hosted human decisions for Spec Kit

Owner: task-16a.14. The first-party `extensions/reviews` extension supplies
`speckit.reviews.request`, `speckit.reviews.inspect` and
`speckit.reviews.reconcile`. Install it in an initialized consumer:

```sh
specify extension add --dev /absolute/gh-agentic-workflows/extensions/reviews
```

This extension adds review operations and agent instructions. Native YAML owns
stage order and the planning branch. It does not install a preset or replace
the core command files.

## Start

Use the shared `workflow_operation` client or CLI described in
[agent workflow tools](agent-workflow-tools.md). Select the pinned
`.github/agent-workflows/sdd-start.yml` workflow. The Request uses `pi-text`,
an exact engine commit, the bound workspace, no additional source members, and
these inputs:

```json
{
  "operation": "start",
  "topic": "Specify a scan-first Brownfield adoption trial. Leave adoption open; preserve approved architecture and existing agent instructions.",
  "bead": "task-16a.14"
}
```

Optional `evidence` is an exact document pin. Optional `origin` is an existing
vk-session response binding, not source authority. The shared
`workflow-process.yml` Actions entry executes the graph's Git-owned binding.
No dedicated SDD Actions workflow is needed.

The binding initializes an isolated consumer, installs the extension and loads
the actual core specify/clarify/plan command files from the pinned installation.
The prompts adapt file/branch operations to hosted artifact I/O. This is not an
unmodified invocation of the core slash commands. Agents have no tools, source
editing, delegation, publisher or storage credentials. Trusted shell steps
validate and publish bounded structured content returned by the agents.

Start ends after specification and clarification-form publication. Its result is
`awaiting-human`, a 64-hex checkpoint identity, an exact review pin and `reportUrl`.
A green job means the boundary was published, not that the human approved it.

## Inspect and continue

Inspect the retained run handle; do not start another run to poll. After a human
submits the expected form, obtain its immutable response pin. Select
`.github/agent-workflows/sdd-continue.yml` at the SAME engine commit, using a
fresh request ID and inputs:

```json
{
  "operation": "continue",
  "checkpoint": "THE_64_HEX_ID_RETURNED_BY_START",
  "response": {
    "resource": "review-requests/ACTUAL_REQUEST/responses/ACTUAL_RESPONSE.json",
    "version_kind": "git-blob",
    "version": "ACTUAL_RESPONSE_BLOB",
    "snapshot": "ACTUAL_RESPONSE_SNAPSHOT"
  }
}
```

These placeholders are not runnable identities. Never synthesize a human answer.
A notification can return the originating agent to reconcile. This pilot does
not install a new response-to-Actions webhook or label SDD as a QRSPI process.

Before inference, validate workspace, engine, current request/member revisions,
exact submitted form, production schemas and reviewer authority. The pilot uses
`DEVELOPMENT_OPERATORS` as its human reviewer allowlist. Preserve the ENTIRE
response: forms, comments, intent, all choice/question notes, additional_notes
and next_instruction. The reconciled spec retains the immutable response pin.

The YAML plans only when requirements are clear. Readiness is not content approval
or source-change permission. Unresolved input returns `needs-discussion`, the
retained spec and rationale; this pilot does not yet create another clarification
form automatically. A successful plan is published with the reconciled spec in a
linked document-only review. Neither graph implements source changes.

## Retention and uncertainty

Validated stage results are saved before publication and native archival. Raw
sessions stay in private S3; no Actions artifacts are used. Continue never runs
specify. Generic request admission fences replay. A provider-side S3 conditional
create (`If-None-Match: *`) also fences competing continuations. This is distinct
from the historical PrivateStore preflight. No claim is automatically expired.

After uncertain model, publication, claim or archival effects, inspect retained
stage results and publication references. Do not change identity and replay.
General automatic recovery of failed mechanical stages is not implemented.
`sdd-recover.yml` is an explicit no-inference recovery for a failed start whose
single, normally-settled native answer was archived but not published. Its inputs
are operation `recover`, `failedRequestId` and the exact `failedEngine`. It verifies
the original workspace/engine/invocation and native completion, uses a conditional
recovery claim and publishes that retained answer under a new invocation. It will
not recover an already-published checkpoint or overwrite retained stage output.
The recovered checkpoint is bound to the recovery engine for later continuation.

If an earlier recovery failed before saving any stage or checkpoint, a new
explicit recovery may name `failedRecoveryRequestId`. The host verifies that
invocation's failure and original binding, then transfers the observed recovery
claim with provider-side `If-Match`. It does not steal an active or uncertain
claim. Trusted publication shells retain bootstrap HOME and its Git credential
configuration; only the inference subprocess receives the isolated agent HOME.

SDD authoring explicitly permits a bounded 32KB result because specification and
form are returned together. The shared tool-less Pi adapter retains its 8KB
default; only a trusted host environment can select a limit up to 64KB. This is
not a larger native archive allowance. Private archival includes the engine
diagnostic log as well as the native sessions.

## Checks

```sh
npm run check --prefix .github/qrspi-hosted
WORKFLOW_SPECIFY=/absolute/pinned/specify \
GITHUB_ULTIMATE_ROOT=/absolute/pinned/production/protocol \
node --experimental-strip-types --test .github/qrspi-hosted/sdd-review.test.ts
```

Tests use production response validation and real pinned Spec Kit/Pi with synthetic
inference. They check stale/draft/unauthorized feedback, all feedback fields, the
blocked planning branch and no specify replay. They do not establish a real human
submission or deployed automatic continuation. Record actual CI evidence in the
owning task and exact-code review.

The integrated host test also executes the real start/continue binding and shell
steps with the published nugs CLI, a local bare Git store, a local S3 fixture,
the production protocol and synthetic native inference. It checks publication of
the initial checkpoint and linked plan, retained stage results, response provenance
and duplicate-continuation refusal. A separate stage test checks retention before
publication failure and the unresolved-feedback result. These are local integration
checks, not real-provider or human-submission acceptance.

Full context and core prompts travel through private files and Pi stdin, not one
large argv element. The native smoke includes 180KB context. Start rejects Bead
IDs containing colons before inference because the current publication resource
contract cannot represent those paths. Draft form serialization can add the
standard format discriminator, translate multi-select to choices, and place a
top-level textarea notes field inside questions without changing authored text or
choices. Unknown/ambiguous fields still fail production validation. Raw authored
values are retained alongside normalized values; no human answers are synthesized.
