# Workflow capability candidate

Owner: task-16a.12.7. This is the candidate shared Devframe definition/invocation
package, not a released or installed MCP server and not the completed cutover.

All tool names, schemas, descriptions and validated handlers originate in
`src/definitions.ts`. Direct Pi, official-SDK MCP, CLI and Actions projections call
the same Devframe invocation. Arguments are one flat object across adapters, not
the stock positional `arg0` envelope. A fresh collector/context is bound per call.
Authorization, actor, signal, services and allowed exposure come from trusted hosts.

Submitted defaults are receipt-backed standalone results, configured private-store
onboarding and explicit workflow publication. Publication modes remain configurable.
Cross-repository source identity includes the pinned unchanged dependency context.

`npm run check`, `npm test` and `npm run bundle` qualify this layer only. Runtime
service integration, production atomic admission cutover, actual Git/source-vector work,
canonical onboarding, deployment catalog loading, human continuation, review
publication, source-repo actions/workflow_call, released consumer integration and
real OpenCode/browser acceptance still require implementation. No legacy executor
has been wrapped as a Devframe service or switched on behind a fallback. Keep the
candidate private until the complete replacement is qualified and released.

The browser bundle uses the documented narrow Devframe 1.4.0 unused Node import
annotation and fails on any surviving external import. This does not qualify raw
unbundled browser imports, workerd execution or a deployed authenticated service.

## Registered agent results

`agent_result_submit({key,payload})` uses the dependency-free protocol and service
in `src/agent-result.ts`. The trusted host binds invocation, session, occurrence,
context and validator identity; these are not caller-controlled arguments. Payload
semantics belong to that workflow's validator. Identical submissions return the
same receipt; conflicting sealed intent and corrupt/foreign records fail closed.
Task effects must be denied after sealing, including an uncertain write outcome.

The service requires an already-authorized single owner and immutable persistence
with readback. Its local serialization queue is not distributed admission or
stale-worker fencing. The native development/review adapter consumes this same
service and input schema. Generic graph registration, cross-job restoration and
the released all-surface runtime binding remain separate acceptance work.

## Fenced checkpoint foundation

`src/admission.ts` carries forward the conditional authority from preserved backend
candidate `6ad1bff`; it does not activate that candidate's rejected runtime binding.
The authority creates one record for an actor/workspace/key, reuses identical
resolved intent, rejects changed intent, and uses opaque conditional versions for
updates. Cancellation is sticky, dispatch phases cannot regress, and uncertain
writes require read-only reconciliation. Browser/agent inputs cannot configure it.

`src/recovery.ts` adds recovery ownership to that same execution record. The host
registers an occurrence, context/environment digests, owner and inherited deadline.
Only an explicitly stopped owner may publish a content-addressed checkpoint and
release it. A conditional claim admits one next owner, advances its fence and
consumes one of two continuations. There is no expired-lease takeover. Active,
quiesced, canceled, expired, terminal and exhausted states cannot be claimed.
Persisted observation high-water marks also reject clock rollback after restart;
the original deadline and consumed continuation allowance cannot be reset.

A checkpoint is one bounded generation covering `workspace`, `native`, `engine`,
`definition`, `results`, `effects` and `environment`. It pins exact session and
engine paths plus intent/context/environment identity. Claim validates complete
native JSONL and the session ID and accepts native `paused`/`failed` state only.
`running` is retained as evidence but cannot be relabeled or automatically resumed.
Unresolved effects and non-restorable processes prevent an automatic claim.

The TypeScript host adapters are `.github/qrspi-hosted/r2-records.ts` and
`recovery-files.ts`. R2 uses an explicit trusted installation profile, a separate
`executions/<scope>/` namespace and actual `If-None-Match`/`If-Match` writes with
SDK retries disabled. It never falls back to the cache binding or ordinary PUT.
Immutable payloads are read back before the execution head is conditionally
published. The existing non-atomic `PrivateStore` is not this authority.

Before capture the trusted host must irreversibly close/drain tool admission,
stop/join **all** writers including descendants and background services, flush
native/results/effect state, then attest the observed termination. `serveTools`
now exposes `quiesce(signal)` for the admission/drain part. Aborting its wait is
not proof of quiescence. An evidence digest is a host attestation, not an independent
remote process-liveness oracle. Every effect-capable host must enforce ownership;
an ownership check alone cannot atomically fence an unrelated external service.

The filesystem adapter preserves regular-file bytes, ordinary modes, empty
directories and absent/deleted paths in a new generation container. It refuses
existing destinations, symlink parents, symlinks, hard-linked files, special files,
special mode bits and oversized trees. `.git` is excluded: fresh Git attachment,
index/merge state and source-vector restoration remain host integration work.
This is not a snapshot of an actively mutating tree or a process-memory image.

Qualification includes separate-client conditional HTTP races, landed-write/lost-
acknowledgement reconciliation, cancellation/deadline races, stale fencing,
corruption, native-state eligibility and a fresh OS process restoring a real dirty
Git working tree plus session/retry/result/effect files. The wire server models
conditional semantics; it is not a live R2 qualification. Production dispatch and
all effect writers have not cut over. Supported killed-running recovery, scheduled
wakes, aggregate provider budgets, source attachment, custom graph/goal/interview
witnesses and full mutable-agent hosted acceptance remain open.
