# Remote-only increment: authority and immutable admission

Owner: task-16a.12.7.25 / task-16a.16. This is a source-owned acceptance specification, not live-provider acceptance.

## Increment 1 contract

`src/remote-services.ts` embeds in a credential-owning extension or a Node stdio host. It imports no local executor, daemon, process, filesystem or Node crypto. It uses the genuine canonical Devframe definitions through `invoke`; six capabilities only. The host supplies authenticated **current** grants, managed deployment catalog resolution, atomic conditional records and transport. A descriptor, record or thread link never grants authority.

`src/remote-contract.ts` separates receiving deployment (repository/ref/SHA/Actions entry), runtime package/checkout, definition/resource closure, source/effect vector and trusted logical thread provenance. The complete spec is frozen before dispatch. The canonical receipt remains unchanged; the separate remote record binds it to the full specification, so historical strict receipts remain valid. New records use a separate schema/key namespace, not the local candidate's profile or recovery lifecycle.

`src/remote-github.ts` is a production REST adapter: current App user/installation/repository-role verification, managed catalog reads at exact commits, declared resource closure existence, separate runtime/source commit checks and receiving-branch verification before one dispatch. Credentials stay in trusted connections. It deliberately exposes catalog interfaces before generic execution is qualified; only development has an input adapter. Every canonical invocation must construct a fresh GitHub host; authenticated contexts cannot be reused across calls. The remote service composition is usable through canonical `invoke`, genuine MCP projection and the exported remote package entries, but not yet connected to production extension settings or runner bootstrap.

The deployment catalog version 1 stores `{version:1, workflows:[{descriptor:<canonical descriptor without definition>, definition:<relative YAML path>, resources:[<relative path>]}]}`. Paths are pinned to the fetched catalog commit, avoiding a self-referential commit SHA inside its own catalog. The independently configured standing workflow allowlist filters this catalog; the catalog itself never grants execution.

Atomic `replace(id, expected, record)` is mandatory; null means create-only. Transport retries must be disabled for dispatch and conditional writes. A successful create followed by a crash leaves known-unsent; an explicit same-key retry may claim that transition. Attempted dispatch is never blindly replayed, even after lost ACK. Provider correlation is the execution ID and specification digest. Unknown effects require observation, not lease expiry. No index is needed for direct lookup; scoped authoritative paginated discovery is a required adapter operation, not a best-effort secondary index.

## Cases (controlled effects, no provider acceptance)

- REMOTE-01: two workspace contexts sharing one host/store admit independently, without variable mutation. Changing defaults cannot change a retry's exact deployment/runtime/resources/source pins.
- REMOTE-02: concurrent same-key callers dispatch once. Reusing key with changed input or trusted thread context conflicts.
- REMOTE-03: fresh instance finds known-unsent and explicitly retries; attempted/lost ACK is returned without another send. Crash before conditional-write ACK is reconciled by reading, never by assuming ownership.
- REMOTE-04: old records stay readable after defaults change. Current actor/workspace/deployment/definition/runtime/source grants are still checked on reads, retries and discovery; revocation denies. Forged refs/digests and record identities fail closed.
- REMOTE-05: thread discovery uses logical identity and remote records without browser profile state. Import changing storage locator keeps logical identity; locator is not part of the run key. Distinct provider IDs remain in canonical receipt.
- REMOTE-06: real MCP handshake/list/read runs against this composition without dispatch. Actual browser-platform bundle rejects Node dependencies. Fixture transport is labelled and establishes neither S3 atomic semantics nor GitHub/Kody authentication acceptance.

## Explicit continuation boundary

This increment is not wired to the production extension or Actions runner. Do not route the new receipt into the old whole-profile runner. Next increment must implement qualified S3 conditional/discovery adapters, origin-to-one-connection mapping, exact runner bootstrap/claim, current-grant revalidation, and stdio startup. Then thread UI/import and response action isolation, native goal reconciliation plus delivery/wake mechanics, and diagnostics qualification follow. The remote specification currently retains logical goal/node/process/checkpoint references as provenance only: it does not implement one-node-generation or exclusive-checkpoint effect admission, verified-delivery/wake retention, or semantic reconciliation. Those must be connected before claiming durable-goal execution. Save-only/default/alternate response effects and goal scheduling are deliberately not inferred from these admission records. No new browser scheduler, goal-wide cap, live notification or local fallback is introduced.
