# Selected deferred original-session phases — source seam, not activation

This candidate is **partial integration**. It does not activate interviews in any
existing workflow, recover historical B/C, dispatch work, or claim backend cutover.
Base inspected: a1082bec08e633f72ff5de56a89ae6e540bd2a56 (no drift).
The accepted private design/review blobs and actual B/C payloads were not present
in this assigned checkout; tests label those shapes as structural fixtures only.

## Result contract

`results-primary.ts` binds arbitrary role/invocation/repair identity, original
execution, native session ID **and absolute native file**, input vector digest,
output candidate, trusted context digest and explicit native assistant entry ID.
Its cloned, frozen result has a content digest. `primaryEntry` resolves that entry,
never the last assistant after continuation. Development completion persists the
seal separately before evidence finalization. For implementers the candidate at
that boundary is the assigned base; the later frozen output commit remains in the
existing candidate receipt. This does **not yet** bind that later output commit
into a generic invocation record. The development context digest currently covers
selected model, initial models file and schema label only; it is not a complete
restorable system/tools/resources snapshot. The adapter must capture and verify
that trusted configuration before permitting continuation.

The explicit terminal-result parser requires a unique opening marker and a whole
JSON object. A missing close is allowed **only** when the rest of the response is
that complete JSON object; no brace extraction, later-object selection, truncation
repair or inferred approval. Default/legacy tagged readers still require a close.
This supersedes blanket prose rejecting all unclosed envelopes for this explicit
terminal contract only. Role schema and candidate validation remain mandatory.
`results-recovery.ts` preserves the original text/digest and reads at most one
supplied exact-identity formatting receipt; it schedules nothing. A valid missing
close needs no model call. Invalid original and invalid recovery remain exhausted.

## Internal B adapter contract (not an imaginary runtime API)

`SessionPhaseServices` is an injected TypeScript interface, not an execution store
or public transport selector. The original execution owner must implement:

* Registration/lookup of `InvocationIdentity` for **every** actual invocation,
  including dynamic native YAML roles/fan-out/repairs, or explicit missing states.
* `claimPhase`: exclusive original-execution phase authority, one formatting
  attempt and workflow-selected interview budget. No new workflow_run identity;
  no PrivateStore check-before-PUT described as CAS. Lost ack is uncertain.
* `continueExact`: verify registered native file/ID, sealed boundary and original
  context digest; retain original model/provider/system/schema/resource settings;
  use `--session <explicit-original-file>`, never latest/continue, never captured
  stdout as the native session. Load `session-phase-extension.ts` alongside the
  original extensions. Enforce host cancellation/process-group termination and
  deny execution at the original host capability endpoint too. Do not replay tools.
* `retain`: store raw phase/session/response/metrics privately under the original
  execution using the existing service, not Documents or Actions artifacts.

The helper clips the continuation timer to the invocation deadline and caller
ceiling. It does not make injected claim/persistence I/O bounded automatically:
those services must obey their own existing execution deadline. The helper must
not be exposed as production-ready until that binding is supplied and tested.
Pi hooks enforce the selected phase, not role scheduling. Schema registration is
unchanged while tool_call blocks native/MCP/nested codemode execution and aborts.
Provider payload controls are intentionally OpenAI-completions-only at this pin;
1000 output tokens is a configurable ceiling, not a cross-provider claim.

## Native workflow resources and remaining composition

`deferred-session.yml` and `format-session.yml` are explicit native workflow
resources, not overlays. The selected owner installs with `workflow add --dev`
and explicitly composes the installed ID **after initial result/review publication**.
Fan-out, role coverage and budgets belong in that selected YAML/resources, not a
shared runner graph-ID/reviewer count switch. Deferred items are opaque registered
invocation handles bound through env, never shell-interpolated model data.
`SESSION_PHASE_STEP` is a required **unimplemented B-bound adapter**; these resources
are not an executable default. Standalone receipt workflows gain no mandatory
report-author, deep-analysis or review-task stage.

Remaining owner integration: generic registration/context restoration; bounded
format-recovery dispatch; durable phase exclusivity; host-endpoint denial;
workflow-owned analysis/interview publication join with attributed role/session
notes, expected versions, linked follow-ups for answered revisions, private
receipts and bounded uncertain publication without effect replay. Delivery,
provider/job, primary, report and diagnostic facts must stay separately queryable.
No changes to delivery or publication state were made in this candidate.

## Reproduction and evidence

Use existing locks without modifications:

    cd .github/qrspi-hosted && npm ci --ignore-scripts --no-audit --no-fund
    cd ../.. && uv sync --project .github/qrspi-spec-kit --frozen --python 3.12.16 --no-dev
    cd .github/qrspi-hosted
    npm run check
    node --experimental-strip-types --test results-primary.test.ts session-phase-native.test.ts pi.test.ts

CI pins uv 0.13.7, Spec Kit 980b3d027f4bd7958c35f97f618d854b41320e3f
(1.4.3), Python 3.12.16, and npm pins Pi 1.5.2. This worker exercised
those pins with Node 22.23.4. For optional source search, the existing Nix fixture
pins nixpkgs b6018f87da91d19d0ab4cf979885689b469cdd41; the worker used
`nix shell github:NixOS/nixpkgs/b6018f87da91d19d0ab4cf979885689b469cdd41#ripgrep --command rg ...`
when rg was absent. This is task-local tooling, not a persisted environment change.

The native witness uses real pinned Spec Kit shell steps and real Pi with a local
synthetic inference server. It proves same-file append, original-result retention,
stable serialized tools/history, OpenAI payload ceiling and forbidden-call denial
without inference retry. It is **not** a witness for deferred fan-out composition,
MCP-server integration, live billing/cache causality, backend phase services,
publication join, or real-provider cancellation. Unit fixtures cover timeout,
cancellation and lost-ack outcomes at the typed seam. Existing real development
loop/retention tests were also run. Parent must preserve and qualify the exact
candidate with independent tester/reviewers; no commit, remote publication,
independent approval or destination delivery was performed by this implementer.
