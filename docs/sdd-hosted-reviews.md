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
Automated recovery of failed mechanical stages is not implemented by this pilot.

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
