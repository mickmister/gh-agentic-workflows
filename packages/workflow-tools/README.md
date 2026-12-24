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

`pnpm run check`, `pnpm test` and `pnpm run bundle` qualify this layer only. Runtime
service integration, production atomic admission cutover, actual Git/source-vector work,
canonical onboarding, production deployment-loader integration, human continuation, review
publication, source-repo actions/workflow_call, released consumer integration and
real OpenCode/browser acceptance still require implementation. No legacy executor
has been wrapped as a Devframe service or switched on behind a fallback. Keep the
candidate private until the complete replacement is qualified and released.

## GitHub user authentication for the Actions service

`packages/workflow-runtime/src/actions-service.ts` accepts GitHub App user tokens,
fine-grained PATs and classic PATs. A PAT is a personal access token for a GitHub
account. The service authenticates `/user` for every request and checks the configured
member, workspace and repository scope. App user tokens still require matching
installation grants. PATs require direct access to the configured runtime and source
repositories, Actions read access and a write, maintain or admin account role.
GitHub enforces Actions write on the actual dispatch. Read access alone does not
prove that a token can dispatch. Failed or uncertain dispatches retain their logical
key so retries cannot start duplicate work.

Retained launches distinguish `github-pat-user` from `github-app-user`. For PATs,
`installationId` is the configured service scope, not a claim of App membership.
The caller cannot supply a verified principal or change the configured source branch.

The operator must deploy the updated service behind its existing TLS proxy.
The entry point is `node --experimental-strip-types .github/integrations/workflows/main.ts serve`
with a valid `WORKFLOW_PROFILE`.
`config/workflow-actions.example.json` is an example, not a production deployment.
A mobile update alone does not update this service. Public tool definitions and
invocation schemas stay compatible with the existing consumer package.

## Product environments (local candidate correction)

Canonical definitions/contracts/deployment loading and the Pi projection remain
browser/workerd products. Their bundle gate rejects every surviving external
import; the Pi bundle retains the narrow Devframe 1.4.0 unused Node hash annotation.
This does not qualify raw unbundled browser imports or workerd execution.

The genuine `devframe/adapters/mcp` host is **Node 22.19+ only**, not a browser or
workerd product. It uses the recorded `@devframes/agentic@1.4.0` pnpm patch to expose
trusted optional SDK call context without changing default-hook-omitted behavior.
Only modern HTTP protocol `2026-07-28` is selected: legacy stateless cancellation
failed qualification. Stdio refuses because its production lifecycle is unqualified.
The Node bundle permits only Node builtins as external imports. `closure-audit.ts`
parses every input for variable imports; only the exact hashed Devframe 1.4.0
`services-install-DCuDzMJ-.mjs` extension site is reviewed. Its caller is
`DevframeServicesHostImpl.importServiceDefinition`, entered by descriptor-only
service installation. This product non-configurably denies `ctx.services.install`
before fixed canonical tool registration; no service descriptors, workspace plugins
or package names are accepted from profiles/callers. The generic upstream loader
remains genuine bundled code but is not enabled product authority. Unknown/changed
dynamic import sites and all third-party externals fail the build.

The public Node-only `./mcp` export uses the self-contained bundle and shipped
NodeNext declarations with an explicit host connection shape, not patched adapter
internal types. Bundles emit exact input hashes, targets, builtin imports, extension
audit and adapter patch provenance. Private clean-installed SDK wire/types tests
qualify that package boundary only, NOT the complete local runtime or safe launch.
Existing public `./definitions`, `./pi`, `./contracts` remain executable
NodeNext JS/declarations without a loader.
No consumer artifact refresh or publication is part of this correction.

## Read-only native package discovery (milestone 1a)

`src/deployment.ts:loadDeployment(config, { read, list })` loads ordinary native
Spec Kit packages without `x-host`, `x-portable`, binding modules or authored leaf
inventories. The JSON catalog remains an exact list of `{path}` workflow-definition
selections (maximum 32), not an inventory of package contents. Each selected YAML
must live in a package directory. Runtime, deployment and source-vector pins are
independent, required identities; no branch or source-derived runtime default is used.

The trusted transport receives exact `{repository, commit, path, maxBytes}` reads
and `{repository, commit, path, maxEntries}` package-root listings. Reads return
`{repository, commit, path, type: 'file', text}`; listings return
`{repository, commit, path, entries: [{path, type: 'blob', mode}]}` with repository-relative
paths and regular Git modes `100644` or `100755`. A listing must be **complete** at
that exact revision, or fail. Graph data cannot supply transport authority.
`src/deployment-git.ts:gitDeploymentTransport(directory, repository, signal)` is the
separate Node-only implementation: complete bounded `git ls-tree` at the pinned
revision, exact untrimmed UTF-8 `cat-file` blobs, no mutable worktree scans or network.
Before either entry point accesses any path, hardened `cat-file -t <exact SHA>` must
identify a commit object. Root trees, annotated tags (without peeling), blobs and
missing objects refuse before catalog/package materialization.
It binds the host-selected repository identity to the host-selected local Git store.

Every distinct package root is listed once. All listings and their deduplicated
union are validated before definition/resource body reads: exact identity, package
ownership, selected-definition presence, duplicate/prefix ambiguity, regular mode,
256-file aggregate count (including catalog), and 64-component depth. Definitions
retain strict YAML duplicate/alias/anchor/tag/merge protections and depth 64. All
bodies are text-only (no NUL), at most 128000 UTF-8 bytes each and 2048000 total.
Companion YAML, scripts and prompts are included unchanged; prose is never scanned
for guessed references. Missing trees or incomplete/oversized transports must fail,
not silently omit entries. Shared package closure is fetched once.

Discovery descriptors retain native workflow identity plus the actual `inputs` and
`outputs` declaration maps in the historical `inputSchema`/`outputSchema` fields;
these are **not** synthesized JSON Schemas. Native descriptors explicitly emit
`interfaceEncoding: 'spec-kit-native'`. Existing legacy descriptors may omit the
encoding (normalized to `'json-schema'`) or declare `'json-schema'` explicitly.
Consumers must branch on this discriminator: only JSON Schema metadata belongs in a
JSON Schema validator/form generator; native declarations must be displayed as native
metadata or delegated to Spec Kit, never silently treated as unconstrained JSON Schema.
Discovery tools expose the discriminator and its semantics in their output contracts.
Full native graph validation and scheduling
remain the pinned engine's responsibility. `effects: 'workflow-owned'` means the
loader cannot classify authored effects. `capabilities: []` and `qualification: []`
assert no host authority or qualification. Native `requires` is advisory metadata,
**never an authorization ceiling or grant**, and is not projected as permissions.
Existing trusted capability admission remains mandatory for later execution. Loading
scripts/shell is read-only discovery, not authorization to execute them or a sandbox.

The deterministic opt-in native witness is
`SPECKIT_CLI=/absolute/path/to/pinned/specify node --experimental-strip-types --test test/deployment-git.test.ts`
(from this package directory). It materializes pinned bytes into a disposable project,
installs by native `workflow add --dev`, and deliberately **executes** a harmless
installed-ID parent/child scalar-I/O/resource fixture. It performs no inference.
Without `SPECKIT_CLI`, ordinary Git tests run and that native witness is explicitly skipped.

This is not the completed runtime. The active executor
`packages/workflow-runtime/src/spec-kit-executor.ts` still has its existing `x-portable` restrictions
and is deliberately unchanged. Milestone 1b still needs generic invocation/session
serialization and the production native invocation package; active executor/admission
integration remains milestone 1. Clean-runner restoration, authenticated human gates
and mobile dogfood acceptance are not established by these loader tests.

## Native single-turn invocation candidate (milestone 1b)

`src/agent-invocation-contract.ts` is the browser-safe scalar contract;
`definitions.ts:agent_invoke` is canonical validated invocation. It requires a
trusted `Invocation.nativeWorkflow` binding in addition to ordinary authorization.
It is internal: ordinary workers cannot invoke it, and allowed-name projections
must not expose it to workers. A forged execution reference supplies no authority.

`src/agent-invocation.ts:AgentInvocationService` uses existing AdmissionAuthority,
RecoveryAuthority and ConditionalRecords. The stable child key includes parent
execution, authored invocation key and logical business generation; its resolved
intent includes pinned prompt/schema/policy hashes, source vector and stable parent
context. Changing recovery fence does not change intent. Completed calls return
retained results; conflicting or uncertain attempted calls never blindly dispatch.
Session origin/head/active metadata uses the existing admission record and CAS,
not a new registry or in-process lock. Completed primary results are immutable.
Verified completion head metadata is immutable on the child. Current-authority
retained-result reuse CAS-reconciles a matching origin active child after exact
native prefix verification; uncertain attempted turns and conflicting owners never
release. Known-unsent contention can retry the same authored identity, including
partial acquisition with a child-phase CAS election. Late channel/fence loss does
not erase factual completion and cannot authorize further effects or stale release.
Payload is explicit bounded authored data included in request identity. Shared
harness identifiers are neutral; unsupported adapters refuse before inference.
Declared schemas preflight before dispatch; general JSON results retain explicit
valid/invalid/not-requested status, text and session handle for workflow-owned repair.

The trusted host injects admitted-resource resolution, retained native prefix
resolution and a bounded single-turn harness. `packages/workflow-runtime/src/agent-invocation.ts`
implements Pi with existing launcher/retry/capture/tool services and freshly scoped
worker tools. The ordinary native child package is documented in
`packages/workflow-runtime/resources/spec-kit/agent-invocation/README.md`. Native scheduling remains Spec
Kit's responsibility; no graph interpreter or production executor cutover is added.
This candidate is not a qualification of complete portable restore or app dogfood.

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

The TypeScript host adapters are `packages/workflow-runtime/src/r2-records.ts` and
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
