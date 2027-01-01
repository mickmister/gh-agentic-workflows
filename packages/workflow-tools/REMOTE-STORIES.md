# Remote-only increment: authority and immutable admission

Owner: task-16a.12.7.25 / task-16a.16. This is a source-owned acceptance specification, not live-provider acceptance.

## Increment 1 contract

`src/remote-services.ts` embeds in a credential-owning extension or a Node stdio host. It imports no local executor, daemon, process, filesystem or Node crypto. It uses the genuine canonical Devframe definitions through `invoke`; six capabilities only. The host supplies authenticated **current** grants, managed deployment catalog resolution, atomic conditional records and transport. A descriptor, record or thread link never grants authority.

`src/remote-contract.ts` separates receiving deployment (repository/ref/SHA/Actions entry), runtime package/checkout, definition/resource closure, source/effect vector and trusted logical thread provenance. The complete spec is frozen before dispatch. The canonical receipt remains unchanged; the separate remote record binds it to the full specification, so historical strict receipts remain valid. New records use a separate schema/key namespace, not the local candidate's profile or recovery lifecycle.

`src/remote-github.ts` is a production REST adapter: current App user/installation/repository-role verification, managed catalog reads at exact commits, declared resource closure existence, separate runtime/source commit checks and receiving-branch verification before one dispatch. Credentials stay in trusted connections. Increment 3 admits development Git bundles and bounded read-only native managed graphs through explicit adapter/interface/capability contracts; unknown adapters and effect widening refuse. Every canonical invocation must construct a fresh GitHub host; authenticated contexts cannot be reused across calls. The remote service composition is usable through canonical `invoke`, genuine MCP projection and the exported remote package entries. Increment 2 connects private Node S3 storage, genuine separate stdio, a new receiving workflow and fenced bootstrap/native adapter; production extension origin settings belong to the browser lane. See `REMOTE-HANDOFF.md` for exact settings/storage/claim contracts and qualification.

The deployment catalog version 1 stores `{version:1, workflows:[{descriptor:<canonical descriptor without definition>, definition:<relative YAML path>, resources:[<relative path>]}]}`. Paths are pinned to the fetched catalog commit, avoiding a self-referential commit SHA inside its own catalog. The independently configured standing workflow allowlist filters this catalog; the catalog itself never grants execution.

Atomic `replace(id, expected, record)` is mandatory; null means create-only. Transport retries must be disabled for dispatch and conditional writes. A successful create followed by a crash leaves known-unsent; an explicit same-key retry may claim that transition. Attempted dispatch is never blindly replayed, even after lost ACK. Provider correlation is the execution ID and specification digest. Unknown effects require observation, not lease expiry. No index is needed for direct lookup; scoped authoritative paginated discovery is a required adapter operation, not a best-effort secondary index.

## Cases (controlled effects, no provider acceptance)

- REMOTE-01: two workspace contexts sharing one host/store admit independently, without variable mutation. Changing defaults cannot change a retry's exact deployment/runtime/resources/source pins.
- REMOTE-02: concurrent same-key callers dispatch once. Reusing key with changed input or trusted thread context conflicts.
- REMOTE-03: fresh instance finds known-unsent and explicitly retries; attempted/lost ACK is returned without another send. Crash before conditional-write ACK is reconciled by reading, never by assuming ownership.
- REMOTE-04: old records stay readable after defaults change. Current actor/workspace/deployment/definition/runtime/source grants are still checked on reads, retries and discovery; revocation denies. Forged refs/digests and record identities fail closed.
- REMOTE-05: thread discovery uses logical identity and remote records without browser profile state. Import changing storage locator keeps logical identity; locator is not part of the run key. Distinct provider IDs remain in canonical receipt.
- REMOTE-06: real MCP handshake/list/read runs against this composition without dispatch. Actual browser-platform bundle rejects Node dependencies. Fixture transport is labelled and establishes neither S3 atomic semantics nor GitHub/Kody authentication acceptance.

## Increment 3 cases

- GIT-01: actual implementer commits two layered WIP changes and one other-repository commit; complete immutable sorted base/tip bundle; no host squash/archive.
- GIT-02: reviewer reads each member log, every commit and aggregate; write/commit/submit, wrong vector/tip/base, incomplete members, uninspected or wrong-identity verdict refuse.
- GIT-03: destination advances after review; Git merge preserves WIP; new bundle identity forces resulting-tree checks and fresh independent native review.
- GIT-04: per-repository publication is not atomic. Lost ACK can reconcile exact head; ambiguous second push stays partial/attempted and neither push repeats.
- DISCOVERY-01: actual pinned nugs CLI discovers two new namespaces in one private local Git store; identical trusted installation settings then load a second namespace in production bootstrap fixture. Foreign/unavailable, scope, current revocation and ambiguous/truncated discovery fail closed. Workflow forwards optional S3 session token.
- MANAGED-01: pinned non-development research graph uses actual Spec Kit/Pi native engine; explicit reader policy/no source effects. Managed REST resolution/reauthorization verifies interface/closure; shell widening fails. No live inference or authenticated provider acceptance.

## Explicit continuation boundary

Increment 2 wires Node S3 conditional/discovery, exact receiving bootstrap/claim, current-grant revalidation, separate native execution, private evidence and stdio startup. Do not route the new receipt into the old whole-profile runner. Production extension origin-to-one-connection mapping, thread UI/import and response action isolation, native goal reconciliation plus delivery/wake mechanics, and diagnostics qualification belong to sibling/follow-up integrations. Actual live Actions/S3/GitHub acceptance remains separate from controlled production-adapter proofs. The remote specification currently retains logical goal/node/process/checkpoint references as provenance only: it does not implement one-node-generation or exclusive-checkpoint effect admission, verified-delivery/wake retention, or semantic reconciliation. Those must be connected before claiming durable-goal execution. Save-only/default/alternate response effects and goal scheduling are deliberately not inferred from these admission records. No new browser scheduler, goal-wide cap, live notification or local fallback is introduced.
