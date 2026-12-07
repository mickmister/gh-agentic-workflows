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

## Authorized lifecycle binding (Lane B)

`src/runtime-services.ts` implements the lifecycle once behind the shared
Devframe definitions. `.github/qrspi-hosted/devframe-host.ts` supplies
`createDevframeHost`: an authenticated installation passes its Actions config,
explicit R2 authority configuration, pinned deployment/runtime/source vector,
workspace authorization and source-context validator. The returned `call`,
`stdio`, `pi` and `mcp` entries use the same trusted `ContextFactory`. Neither tool
arguments nor a caller-supplied actor field can select services or transport.
The default transport uses the existing GitHub API/Actions provider and bounded
pinned Git blob reader. No local `Runs` files are execution authority.

Admission uses R2 create-only/ETag replacement, not PrivateStore cache writes or
local locks. Records retain `known-unsent`, `attempted`, `acknowledged` dispatch
phases and the admission timestamp used for provider correlation. Only the CAS
winner changes unsent to attempted and sends a launch POST. An attempted record,
including a crash before POST or a lost acknowledgement, reconciles read-only:
there is deliberately no automatic redispatch. Unknown conditional-write results
fail closed. Same actor/workspace/key with different resolved intent conflicts.
The complete vector, runtime pin, definition pin and provider run/attempt are
separate receipt fields. Status/evidence project compact provider observations;
a successful job is never methodology acceptance. Accepted candidate and delivered
source remain whatever exact compact observation the workflow actually authored,
not conclusions synthesized by this adapter.

Cancellation request intent is sticky. `cancellationDelivery` separately retains
attempted/confirmed delivery. An interrupted delivery is inspected read-only;
only a trusted `retry-safe` proof of no sent effect permits another attempt. The
Actions adapter currently confirms when the correlated execution is terminal;
it leaves active ambiguous delivery uncertain rather than repeatedly POSTing.
This is not rollback. Wait deadlines abort observation only, including stalled
observations, never provider execution. Status observations do not mutate the
admission head, preventing late reads overwriting cancellation/dispatch authority.
Legacy records without a retained admission time cannot dispatch through this
binding and need an explicit migration.

### Continuation and post-seal repair seam

The trusted optional `ContinuationAdapter` is the exact integration seam:

1. `validateResponse(record, locator, context)` verifies an immutable submitted
   response and returns `{locator, revision, digest}`. This is not a human decision.
2. `prepareRepair(record, response, context)` is A's authorization callback; it
   returns `{invocation, resultIdentity, retainedState, provenance}` for a fresh
   explicitly authorized invocation, retaining prior results/verdicts.
3. `continueAuthorized(record, response, authorization, context)` consumes that
   authorization without reopening sealed task effects, and returns the retained
   lifecycle handle. It must enforce immutable response and authorization bindings;
   no boolean approval or native RUNNING relabeling is supported.

Without this adapter `workflow_continue` explicitly fails. Typed fixtures exercise
callback ordering, but production A integration and end-to-end continuation
qualification remain pending. This lane does not edit A's repair modules.

### Installation migration and qualification limits

Parent integration must wire the authenticated installation entry to
`createDevframeHost` and validate its exact resulting candidate. Existing
`workflow.ts`/operation callers are not silently redirected in this lane. The
current Actions request protocol couples runtime and definition commits; the new
binding rejects split releases explicitly. Supporting split releases requires an
A/input-validation-owned change to the request/dispatch pin interface in
`workflow-contract.ts`, `workflow-actions.ts`, `workflow-host.ts` and the process
workflow YAML before removing that rejection. Source-vector validation must bind
the supplied frozen vector to the installation's trusted workspace context using
`validateSources`; a no-op callback is not a qualified production installation.
The existing catalog must satisfy `loadDeployment`'s full metadata/resource
closure contract; this lane does not change deployment YAML.

Verification uses Node >=22.19 and the existing npm lockfiles:

```sh
npm ci --prefix packages/workflow-tools --ignore-scripts --no-audit --no-fund
npm run check --prefix packages/workflow-tools
npm test --prefix packages/workflow-tools
npm run bundle --prefix packages/workflow-tools
npm ci --prefix .github/qrspi-hosted --ignore-scripts --no-audit --no-fund
uv sync --project .github/qrspi-spec-kit --frozen --python 3.12.16 --no-dev
npm run check --prefix .github/qrspi-hosted
(cd .github/qrspi-hosted && node --experimental-strip-types --test workflow-services.test.ts workflow-actions.test.ts workflow-operation.test.ts workflow-cli.test.ts r2-records.test.ts)
```

The frozen uv setup is the existing project convention, not a new Python host
implementation. Lifecycle production-adapter fixtures use mocked Actions and a
loopback conditional S3 wire server, not live launches or fresh-runner/cloud R2
qualification. Optional search tooling was exercised with
`nix shell github:NixOS/nixpkgs/b6018f87da91d19d0ab4cf979885689b469cdd41#ripgrep --command rg ...`
(the existing runner fixture pin); it is not a runtime dependency.
