# M4 preview: typed native role execution

`preview.ts` exports `createPreviewAgents(provision)` and the single readable
`previewRoles` configuration. This is a worker-owned dependency for the native
TanStack develop workflow, **not** an engine, workflow journal, CLI, sandbox or
model launcher. No historical paths change.

The separate parent-only fixed offline reviewer-turn probe is documented in
[`preview-turn.README.md`](./preview-turn.README.md). The parent verified one
synthetic revision request through OpenCode 1.19.6 and TanStack Harness.

## Integration handoff

Provide `PreviewProvision` explicitly, after isolation is established:

- Trusted absolute task `cwd`; all operations must use the same Work and run.
- `implementer`: original Claude Code first-party SDK session ID, exact model,
  provisioned SDK `query` and isolated `Options`. The wrapper forces trusted cwd,
  conversation ID/model, cancellation and public SDK MCP submission server. It adds
  `mcp__preview__submit_implementation` to the explicit allow-list. The worker
  supplies approved coding capabilities, permissions, environment and runtime.
- `reviewer`: independent original session ID, exact model identity, provisioned
  TanStack `opencodeText` adapter and Harness host. Configure that adapter for
  this exact model/directory and its native permission policy before injection;
  admission verifies the adapter's public `name === 'opencode'` and `model`
  equals the explicit reviewer model. Missing/wrong identity or model is rejected;
  all configured Claude `fallbackModel` values are rejected before dispatch.
  There is no fallback or model substitution. The wrapper opens one stable
  Harness session and pins native OpenCode session continuity via middleware.
- `interviews`: two other provisioned session IDs. Interviews use separate
  sessions with no host tools; Claude native tools are explicitly removed too.
  Worker must deny OpenCode native tools in the interview sandbox/configuration.

`isolation: 'established'` is an admission assertion, **not proof or an isolation
implementation**. Missing wiring is rejected. This code must not be used with a
credential-bearing native shell before the worker establishes filesystem,
process, environment/credential and network containment, disables delegation,
and provides role-appropriate native tool permissions. No live safety is claimed.

Returned plain async methods match the preview handoff:

```ts
implement({ work, task, round, feedback }, signal): Promise<Changes>
review({ candidate, check, task, round }, signal): Promise<Review>
interview({ runId, role, cwd }, signal): Promise<string>
```

Local structural `Work`, `Changes`, `Candidate`, `Check`, `Review` types are
exported until the develop lane integrates canonical declarations. No workflow
result contains handles, signals, tools, undefined values or native sessions.
The only interface addition is the worker provisioning contract above; workflow
method signatures are unchanged. `round` is a nonnegative increasing safe integer
per role, not a maximum number of repairs. The operation ID is a deterministic
JSON tuple of run, role and round. Harness native turn ID is separately bound to
the active operation (it is not assumed to equal `inputId`).

Tool INPUT must include the exact admitted `{runId, operationId, role, sessionId,
tool, candidate, result}` envelope. `candidate` is null for implementation and
the final checked squash SHA for review. Both advertised public tool schemas expose the strict role-specific result
objects (Changes for Claude; Review for OpenCode), including required fields,
SHA validation and rejection of unknown properties. Strict result parsing has no defaults.
A successful callback is only pending: the original session must be observed and
the native SDK stream must end successfully / Harness turn settle completed.
Text and Harness structured output never supply decisions. Invalid or duplicate
submission observed by the host poisons the admission. The SDK MCP server's
public low-level `tools/call` handler owns raw argument dispatch and parsing;
`registerTool` still publishes the strict schema. This prevents McpServer's
pre-callback validator from hiding rejected arguments. Tests exercise malformed
then valid and valid then malformed calls through real MCP and the production
Harness review tool. Any execution error stops further execution;
there is no replay of uncertain effects. Repair submissions retain the complete
prior ordered commit prefix. Workspace code remains responsible for Git ancestry,
cleanliness, candidate materialization and checked-tree identity; this module
does not create, squash or integrate commits.

## Claude first turn and continuation

For a **new** conversation, provision a trusted fresh UUID and set
`implementer.start: 'new'`. The first successful turn uses native SDK
`sessionId: uuid` (not `resume`); repairs use `resume: uuid` only after the
previous stream has settled successfully. An uncertain/failed creation stops
execution; it is never retried automatically. Omitted `start` or `'existing'`
preserves the externally created session contract used by existing host callers.
Set `interviews.implementerStart: 'new'` with a different fresh UUID to create the
separate tool-free interview rather than resume nonexistent interview history.

The public `previewClaudeConversationOptions` routing helper rejects conflicting
SDK session/resume/continue/fork flags, session-related `extraArgs`, and disabled
persistence. Typed `fallbackModel` and model-related `extraArgs` (including
`model` and `fallback-model`, even null-valued flags) are rejected before either
main or interview dispatch. The installed SDK appends extra arguments after its
typed model arguments, so preserving those overrides would defeat explicit model
selection and the no-fallback contract. It does not launch or establish containment. SDK environment input
is copied because the installed SDK mutates that object; trusted host launch
cwd/environment still originate exclusively in `host.ts` and are not inferred
from ambient environment. Supply credentials-free isolated runtime options and
external trusted isolation evidence before enabling any native execution. This
increment does not provide that evidence, provision credentials, or certify a
spawn boundary.

## OpenCode first-run session provisioning

`preview-opencode.ts` exports `provisionPreviewOpenCode(input, signal)`. On an
already running, caller-owned isolated **local loopback HTTP server**, it uses
the installed SDK's public client export to POST two independent empty sessions,
then GET each returned ID to verify exact identity/directory and no parent.
The helper does not prompt or launch an executable. Duplicate IDs, mismatched
host URL/directory/model declarations, missing external evidence references,
redirects, cancellation and failed/malformed responses reject without retry.
Before the first await, the helper captures and validates the URL, directory,
model, evidence references and host opening capability. Allocation and returned
handoff consume only that snapshot; the captured opening method stays bound to
its original receiver. Later caller property changes cannot replace the method
or retarget either session. This does not freeze or attest mutable private state
inside the caller-owned host: that capability remains a trusted responsibility.
Allocation can leave an orphan after partial failure: inspect it through the
owner, never automatically replay or assume rollback.

Supply explicit `baseUrl`, absolute `directory`, `provider/model`,
`evidence: { isolation, interviewNativeToolsDenied }` references, and
`host: { baseUrl, directory, model, open }`. Evidence references are trusted caller
assertions, not independently verified isolation or permission enforcement.
The returned `reviewer` can populate `PreviewProvision.reviewer`; merge returned
`interviews` with the separately provisioned Claude interview fields. Preserve
the returned distinct `reviewerAdapter` for interviews. Each real TanStack
adapter has the exact model/directory and default native session ID; existing
preview middleware also pins and observes that ID. The returned reviewer carries
its allocation `directory` into factory admission: it must equal trusted
`PreviewProvision.cwd`, and both adapters' public directory defaults must match.
A mismatched main or interview directory rejects before either role dispatches.
Both turn configurations explicitly pin directory to the admitted workspace.
Legacy host provisions without an allocation declaration remain supported;
any public directory default they supply must still match the workspace.
Interview Harness tools stay
empty, and both adapters reject dynamic permission requests.

**Permission limit:** installed SDK session creation accepts title/parent, not
per-session permission rules or a model. Model selection is bound by the
adapter, not stored or verified in the empty session response. Rejecting dynamic
permission requests does not disable tools already allowed by native config.
The caller must establish and attest interview native deny-all policy before
allocation/use, with role isolation as needed; no server config is read or changed
here and no native no-tool enforcement is claimed by the loopback tests.

**Confirmed endpoint-attachment blocker:** the installed adapter has no public
`baseUrl` option. `OpencodeTextAdapter.chatStream` requires `SandboxCapability`,
provisions the turn's tool bridge, serializes its URL/auth into
`OPENCODE_CONFIG_CONTENT`, then unconditionally calls
`startOpencodeServerInSandbox`. That public helper calls `process.spawn` with
`opencode serve`, waits for readiness and obtains the endpoint via `ports.connect`.
Turn cleanup disposes the bridge and kills that process. An already running
fixture's URL is not consumed from the allocation handoff; a real stock Harness
rejects it for missing sandbox capability before adapter stream entry. Direct
entry into the actual native generator independently rejects missing sandbox.
No successful adapter turn, native review tool dispatch, MCP availability or
continuation is established by this increment.

The executable blocker test uses actual SDK allocations, the real
`createHarnessHost` with memory persistence and the real returned adapter, not a
fake `host.open` response. It asserts capability rejection, zero adapter stream
entries through Harness, and exactly the four allocation/read-back HTTP calls.
A second direct-generator probe enters native adapter code and fails before I/O.
The attempted repair after failure is rejected without another HTTP request.
These are negative attachment evidence, not a completed adapter transport test.

**Narrow handoff recommendation:** keep this helper allocation-only and do not
advertise an existing-server preview execution route with the installed adapter.
For a later separately qualified native lane, use the standard sandbox provider
and adapter-owned process lifecycle with a durable workspace/native session
store. Verify preallocated IDs remain available to every newly started server,
actual cwd, bridge startup configuration, native permissions and per-turn
cleanup before claiming review/repair continuity. Process lifetime and session
history lifetime are different. No native launch or durable-store compatibility
has been tested here. If attachment to a caller-owned server is required, it
needs an upstream public adapter attachment/bridge lifecycle contract, not fake
spawn readiness, substituted endpoints, ignored kill calls or a private patch.
The owner retains startup/shutdown, permissions, containment and orphan cleanup.
Missing sessions may cause the adapter to allocate replacements; preview's
existing observed-ID checks reject those replacements, not retry them.

`preview-opencode.test.ts` drives the actual installed SDK against a controlled
loopback HTTP fixture, proving request bodies, directory queries, server-chosen
IDs, read-back checks and returned real adapter configuration. An allocation-to-
preview regression assembles the actual returned configuration, confirms matching
workspace admission, and rejects task, reviewer and interview directory mismatches
before query dispatch or Harness open. Preview tests
also verify distinct interview adapter handoff to an empty-tool Harness. This is
not a live native server, Sandbox-capability or end-to-end HTTP bridge test.

## Adapter-managed preview composition

`previewManagedReviewer` from `preview-managed.ts` is the supported composition
for a parent preparing **adapter-owned processes**, not existing-server attachment.
It accepts `{ cwd, model, host, reviewer: { sessionId, sandbox }, interview:
{ sessionId, sandbox }, evidence: { isolation, nativeHistoryAvailable,
interviewNativeToolsDenied } }`. Merge its returned `reviewer` and `interviews`
with the separate Claude provisioning, then call `createPreviewAgents`.

Construct resources with `definePreviewSandbox` from `preview-sandbox.ts`, using
the same public configuration accepted by TanStack `defineSandbox`. This captures
and binds provider create/resume/restore/destroy/delete/capability methods to their
original receiver, freezes the provider capability record and configuration,
then calls public `defineSandbox`. Thus the actual acquisition closure consumes
the stable provider, including after internal awaits. It does not wrap an already
constructed definition. Managed admission rejects ordinary `defineSandbox`
definitions (even shallow-frozen ones) because their closed-over provider/config
cannot be verified. No resources start during construction. Example:

```ts
const reviewerSandbox = definePreviewSandbox({
  id: 'reviewer-resource', provider: trustedProvider,
  workspace: { root: cwd, source: { type: 'none' } },
  lifecycle: { reuse: 'thread', destroyOnComplete: false, snapshot: 'none' },
  fileEvents: false,
});
// Construct a separate interview definition with its own resource ID and policy.
```

Supply these real public sandbox definitions with distinct IDs/resources,
exact workspace root, `lifecycle: { reuse: 'thread', destroyOnComplete: false }`,
and provider-declared ports, background/killable processes and durable filesystem.
Admission rejects missing halves, shared definitions/IDs, wrong root or lifecycle;
no sandbox, provider, model or session is silently substituted. The shared
`validatePreviewManaged` path runs in the helper, final `createPreviewAgents`
admission and before each main/interview dispatch. Managed provisions require
separate adapters, exact public session/directory/model defaults and the required
capabilities on BOTH definitions. Removing the interview adapter never enables
legacy fallback when either sandbox is present. Existing unmanaged
host tests remain compatible; unmanaged composition does not acquire capabilities.

Preview adds public `withSandbox` middleware for each role. Review keeps the
existing context-bound public bridge provisioner so the adapter can provision
MCP and pass its connection configuration at native server startup. Repair uses
the same Harness thread, sandbox definition and native ID. Interview uses a
separate thread/definition/ID, empty Harness tools and a deny-all dynamic handler.
The parent owns explicit sandbox destruction; this code does not destroy durable
resources on turn completion or replay uncertain failures. Factory admission
captures configuration records and the bound host method, retaining the original
immutable sandbox definitions, so later caller assembly replacements cannot
substitute interview adapters or resources. Public adapter defaults and provider
capability results are rechecked before dispatch. Replacing methods on the
original input provider cannot retarget acquisition, resume, restoration or
cleanup, including during asynchronous dispatch. Mutable receiver internals,
nested workspace/policy inputs and native adapter implementation state are not
frozen or attested; parents must not retarget those trusted internals during use.

**Parent prerequisites:** provision preallocated reviewer/interview histories in
the corresponding sandbox's native state store, including the same isolated
HOME/XDG/data paths for every adapter-owned server start. An allocation on an
unrelated temporary server is insufficient. Preserve the workspace/native store
across process disposal, configure executable availability and role permissions,
and verify actual cwd, MCP reachability, network/credential containment and
session lookup before enabling native use. The installed sandbox acquisition
path may create a fresh resource when resume/restoration cannot recover the old
one. Thread reuse and durable-filesystem declarations alone do not prove history
availability: creation, resume AND restoration must preserve the required native
store, and missing preallocated history must fail rather than create a replacement
conversation. Evidence strings are external trust
assertions, not proof. Native built-ins already allowed by config are not disabled
by a rejecting dynamic callback; interview deny-all enforcement is mandatory.

`preview-managed.test.ts` uses real Harness, `defineSandbox`, `withSandbox` and
actual adapters. A parent-only provider tripwire records resource creation and
throws before returning any handle. It verifies sandbox/bridge capability
composition, exact adapters/session defaults, distinct threads/resources, no
missing-capability fallback and no replay after failure. Admission regressions
assemble the actual helper result with missing/shared interview adapters,
mismatched session defaults, wrong directories/models and missing capabilities
on either sandbox. All reject before query, Harness opening or resource creation.
Post-admission assembly replacements retain the original handoff; mutated public
adapter bindings and revoked capability results reject main/interview dispatch.
Immediate replacement of input `provider.create` after review invocation and again
after interview invocation never reaches the replacement: both real Harness
paths invoke the original throwing capability with its original receiver.
`preview-sandbox.test.ts` additionally uses public acquisition with controlled
stored instance metadata to exercise original resume/restoration and cleanup
methods after replacement; it returns no handle. No fake sandbox handle,
process readiness, port endpoint or model response is supplied. This proves public
composition reaches the resource boundary, **not** native launch, MCP dispatch,
server persistence, successful review/continuation or no-tool enforcement.

## Parent-only empty-history restart canary

`preview-canary-parent.ts` is an explicit parent-operated native entry point,
never invoked on import or by tests. It requires Linux, an explicit disposable
network-none admission flag, an absolute native binary, a positive parent deadline
in milliseconds, and no non-loopback interfaces. The flag is a parent assertion,
not container attestation. Do not run it on a developer host. Preparation and
container execution belong to the parent; this increment did not run either.

Dependency closure: a digest-pinned Linux image prepared externally must contain
Node compatible with the installed experiment, the checkout at the reviewed
revision, its complete installed pnpm dependency/symlink closure (including
`tsx`, `@tanstack/ai-opencode` and transitive public OpenCode SDK **1.19.6**),
and the platform-matching native OpenCode **1.19.6** executable plus its runtime
libraries at `/usr/local/bin/opencode`. Copying only top-level node_modules links
is insufficient. No download/install occurs in the canary. Parent must verify the
binary/image provenance and the command below's image digest before execution.

Exact command template (substitute the parent's verified image digest and private
capture path; no credentials, host-home or Docker-socket mounts):

```sh
docker run --rm --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --user 65532:65532 \
  --tmpfs /canary:rw,nosuid,nodev,mode=1777 \
  --tmpfs /tmp:rw,nosuid,nodev,mode=1777 \
  --workdir /app/experiments/remote-composition-protocol \
  --entrypoint /usr/local/bin/node CANARY_IMAGE@sha256:VERIFIED_DIGEST \
  --import tsx src/agent-transport/preview-canary-parent.ts \
  --parent-network-none-disposable /usr/local/bin/opencode 120000 \
  > PRIVATE_EVIDENCE/canary.log 2>&1
```

The deadline is caller supervision, not a product limit. The image must have no
embedded credentials or user configuration. No host filesystem mounts are needed;
only private stdout/stderr capture leaves the container. The command's isolated
network namespace must have no other processes serving the canary port. A port
preflight refuses an existing listener; this is not protection against an
adversarial process racing inside the same namespace.

The runner creates one fresh workspace and independent empty reviewer/interview
HOME, XDG config/data/cache/state paths in `/canary`. Native child environments
are constructed explicitly, never spread from parent env. Auto-update/model
fetch are disabled, default plugins are explicitly disabled via
`OPENCODE_DISABLE_DEFAULT_PLUGINS=true`, configured plugins are empty
(`plugin: []`), providers are empty and permissions deny all. The version and
serve children both use the fresh trusted workspace as their working directory. It checks
`--version`, starts actual `serve` processes sequentially on loopback, waits for
the documented `GET /global/health` response (`healthy: true`, exact version
`1.19.6`), and uses the installed public SDK to allocate one
server-chosen ID per role. It verifies exact directory/ID/no parent and empty
message history, stops the process, restarts against that SAME role data path,
and verifies the original ID and empty history without allocating again. IDs
must differ across roles. No prompts, model requests, arbitrary existing histories
or user configuration are read. Output contains only synthetic IDs/directories
and history counts, never history payloads or native logs.

Readiness is deliberately separate from `GET /session`: that session route can
initialize directory/project state before it answers and was where the prior
parent attempt stalled before allocation. The installed SDK 1.19.6 v2 public
`GlobalHealth` schema documents `/global/health`; the older public session client
has no health method. The readiness probe therefore uses payload-free fetch
validation of that documented schema, keeping the existing public SDK for all
session operations. A healthy response proves process readiness only, not that
session storage initialization will succeed.

Stderr emits only fixed `{ stage, status }` records. Stages are admission,
workspace, version, port, spawn, announcement, readiness, cleanup, protocol and report; statuses
are begin, ok, failed, connection, http, invalid-health, cancelled and process.
Connection failures alone are polled until the parent deadline. The shared
parent health probe uses `redirect: 'manual'`: it never follows Location and
exposes redirects as terminal HTTP failures rather than thrown connection errors.
Exactly HTTP **200** is required by the installed health contract; 202 and all
other statuses fail, even with an otherwise valid body. HTTP failure or
wrong/malformed health is conclusive and triggers cleanup. The final CLI catch
sets the failure exit code without adding plaintext or raw exception output. No response body,
exception/cause/stack, URL, path or session ID is included in failure diagnostics.
Success output still contains only the explicitly synthetic canary results.
Protocol failures remain coarse-grained; fixed readiness diagnostics distinguish
pre-allocation startup failures from later storage/protocol failures without
inspecting arbitrary histories or configuration. A parent timeout is not evidence
of a network policy defect: confirm the namespace has functioning loopback, the
native executable/runtime dependencies are present, `/canary` and `/tmp` are
writable by the selected UID, and the image has no startup config/credential or
entrypoint injection. Network-none and empty role homes remain required; do not
relax them to resolve readiness. No native repair is claimed from fixture tests.

### Announcement ordering and lifetime pipe draining

The parent reported that the offline-environment attempt still stalled before
health. A separate private parent experiment consuming stdout/stderr and waiting
for the listening announcement completed four health checks, cleanups and both
empty-session restarts. That observation does not establish which change caused
the improvement and is not worker-reproduced evidence.

The runner now pipes both native output streams and installs consumers immediately
after spawn. It waits for the exact stdout line
`opencode server listening on http://127.0.0.1:4096` (LF or CRLF) before the first
HTTP request. The installed TanStack local startup uses the public SDK
`createOpencode`; its `dist/server.js` waits for this announcement while consuming
both pipes. The canary is stricter: wrong endpoint, suffix, incomplete output,
stream error or stdout EOF before announcement, process error/exit or cancellation cannot
qualify. Arbitrary noise is drained with constant-memory byte counters; no raw
native lines are stored, logged or included in errors. Both pipes continue to be
drained after announcement and throughout health, SDK operations and cleanup.

The existing parent deadline governs announcement waiting; no extra startup timer
or increased timeout is introduced. Announcement is only an ordering gate, never
readiness proof: exact HTTP 200 health/version and SDK identity/directory/history
checks remain mandatory. Announcement failure goes through the same confirmed
process cleanup coordinator, including cancellation/error/exit. Tests use
PassThrough streams and controlled process events, requiring zero early HTTP
probes, split-byte matching, noise draining beyond pipe capacity, lifetime draining,
wrong endpoint/suffix refusal and cleanup on abort/error/exit/end. No native server
is started. Parent compilation and fresh isolated execution require independent
review of the entire pending increment, including the earlier environment candidate.

### Offline startup diagnosis candidate

The latest parent attempt passed version verification, accepted a TCP connection,
but returned no `/global/health` response before the unchanged 120-second deadline.
That does not prove the listener completed application initialization. A plausible
missing offline prerequisite is default-plugin dependency resolution against an
empty role cache. Disabling model fetching and updates does not itself disable
plugin installation; `plugin: []` alone does not attest that built-in defaults
are suppressed. The candidate change adds `OPENCODE_DISABLE_DEFAULT_PLUGINS=true`
while retaining the empty plugin/provider configuration and all isolation checks.
No cache is seeded, package installed, provider enabled or readiness bypassed.

Evidence boundary: the installed public SDK **1.19.6** declares `plugin` and
`enabled_providers`; it does not declare native environment switches or include
the native startup implementation. Therefore support/effect of the default-plugin
switch in the pinned executable remains a parent verification requirement, not a
worker-established fact or a diagnosed root cause. `qualify-live.ts` and
`OpenCode.Dockerfile` use a different runtime route and only disable updates/model
fetching; their prior success does not prove empty-cache offline startup here.
Both version and serve now run in the same fresh workspace; serve already did.
Git availability may matter later for project/session discovery, but no Git call
or repository initialization is added speculatively before global health. Parent
should verify Git in the image for later SDK project operations if native evidence
shows it is required, without fetching or weakening network isolation.

After independent review, the parent can repeat the exact command above with the
new reviewed revision/image, same binary, deadline and network-none policy. A
health response would distinguish this candidate from the prior stall but still
would not establish causality or session persistence. If health still stalls,
retain stage/status and exit evidence and investigate native startup dependencies
separately; do not increase timeouts, supply credentials or permit networking.
The worker performed no native launch and cannot approve the parent rerun.

`preview-canary-environment.test.ts` launches only ordinary Node children in a
fresh temporary directory. It verifies the actual child environment, absence of
synthetic ambient injection, exact working directory, independent role paths and
unchanged launch settings/storage markers across two child generations. This
validates the OS launch boundary, not native flag handling or OpenCode history.

Startup, identity/history mismatch, uncertain allocation or failed cleanup aborts
without replacement or retry. Successful teardown requires a true SIGTERM signalling result, no process error,
and an observed exit with code 0/no signal or null code/SIGTERM. An error event
never counts as process exit. Failed signalling, unexpected exit/status or process
errors fail qualification; a graceful-stop timeout triggers bounded SIGKILL
escalation and failure even if escalation observes exit. Cancellation is checked
after every cleanup, including final interview cleanup, and before reporting. Container removal owns final
filesystem cleanup on either success or failure. The parent must retain the
container exit status, private output and image/revision pins separately.

`preview-canary.test.ts` exercises the actual installed SDK against controlled
loopback fixtures, including changed/missing identities, changed history, cleanup
failure, uncertain allocation, numeric/blank IDs (rejected before any ID path
request) and cancellation during final cleanup. `preview-canary-process.test.ts`
uses controlled child events to cover signal failure/throw, errors without exit,
expected/unexpected exit and bounded escalation. No child process is created by
these tests. `preview-canary-startup.test.ts` drives the actual readiness and
cleanup coordinator with real loopback health responses and controlled child
events: HTTP failure, invalid health/version, connection cancellation, unexpected
exit and signalling failure emit only fixed diagnostics and run cleanup. Tests
import but never execute native startup. `preview-canary-http.test.ts` uses the
same parent probe against loopback redirects and non-200 success statuses. Every
case receives exactly one health request, never follows the redirect destination,
never allocates, emits terminal HTTP evidence and waits for confirmed cleanup.
These demonstrate the protocol and failure behavior, NOT actual disk persistence.
Only a future successful parent native execution establishes that two empty
preallocated sessions survive server restart with those exact role paths. It does
not prove populated conversation preservation, sandbox resume/restoration,
adapter-owned startup environment equivalence, MCP dispatch, model execution,
review approval or native tool isolation. For later managed composition, preserve
the verified native data paths when constructing `definePreviewSandbox` resources;
container-local canary paths/IDs alone are not a usable handoff to another store.
Main review outcomes and later interviews remain separate.

## Local launch-only provider (replacement increment)

The rejected Docker acquisition experiment and its executable child were removed,
not run. `preview-compose.test.ts` now uses `preview-local.ts`, a real test-only
public TanStack provider inside the parent's existing external isolation boundary.
There is no Docker client import, daemon connection or nested acquisition path.

The provider supplies actual bounded-workspace filesystem operations, stable
in-memory resource resume, immutable role HOME/XDG settings, background serve,
loopback port access and confirmed process termination. It advertises no exec,
stdin, Git, snapshots, fork or network-policy capability. Unsupported operations
reject. Existing path components are checked for symlinks; the fresh workspace
must have no adversarial concurrent filesystem mutation (not a host sandbox).
Durability means storage remains in the same disposable container, not recovery
of provider records across a Node restart. `env.set` accepts only an empty update.
Each provider permits one resource and one launch attempt; successful cleanup does
not enable generation turnover. Provider cleanup synchronously closes admission
and aborts its closing signal before awaiting anything. Acquisition is registered
before its first asynchronous operation; cleanup waits for it and prevents late
publication. Repeated cleanup callers receive the same retained result, including
failure. Creation and resume reject after closure, even if no handle was acquired. Resume returns only a live, unrevoked handle.
Destroyed handles reject subsequent effects while the filesystem remains durable.
Filesystem operations honor their own cancellation signals before effects, in
addition to the provider signal. Workspace checks assume no adversarial concurrent
filesystem mutation; this is a restricted launch subset, not a fully general
sandbox (the general contract expects blocking exec, which remains unsupported).

The local composition explicitly selects loopback through the optional managed
`hostname` input; other managed topologies retain their prior adapter default. Only the exact command
`opencode serve --hostname=127.0.0.1 --port=4096` is accepted, then launched as
fixed argv without a shell. The environment never inherits host settings.
Adapter-supplied bridge configuration is limited to loopback HTTP MCP entries,
merged over deny-all/empty-provider settings. Port occupancy is checked before
spawn. Raw output is drained and discarded; exact announcement and strict HTTP
200/version health must pass before a verified fixed marker is exposed to the
installed adapter. That marker derives from observed native readiness, not a
simulated startup. Startup failure attempts confirmed cleanup before rejecting.
Provider cleanup owns all handles even if adapter startup fails before disposal.
Abort throughout the process lifetime, adapter kill, handle destroy and provider
cleanup share one retained termination promise, including rejection. Destruction
revokes immediately and cancels pending startup, waits for startup settlement,
and then observes that same cleanup result. No failed result is cleared. The
provider rechecks cancellation after port reservation before native spawn.
Port authority is separate from termination ownership: it is granted only after
the real announcement and strict health checks, and is synchronously revoked on
stop, abort, startup failure, child exit/error or destruction. A retained stop
function never authorizes a channel. The startup coordinator has no executable,
admission or spawn capability; tests supply controlled process events and HTTP
responses to this same coordinator, without claiming native readiness. A captured
`beforeWorkspace` scheduling barrier can delay acquisition but cannot authorize
native execution. Controlled tests cover actual create/cleanup interleaving and
actual handle destruction during pending launch as well as startup health/stop
interleavings. Pending launch is registered before admission callbacks run, so
reentrant destruction waits for settlement without waiting on itself.
Executable dispatch is a constant; paths, callbacks and signals are captured
synchronously. A module-private verified parent admission capability is required
in addition to the controlled pre-spawn guard. Fabricated capability objects and
no-op guards cannot authorize native execution. Reviewer HOME is a sibling of,
not beneath, the writable workspace; interview storage is not qualified here.

`preview-compose-parent.ts` is import-safe and requires explicit network-none
Linux admission before filesystem/native work, plus a positive parent deadline.
It verifies native 1.19.6, uses the real managed factory/Harness/adapter, then
cancels at `ports.connect` after verified health and before session lookup/prompt.
This is deliberately a launch/cleanup qualification, not a successful turn or
preallocated history check. No synthetic model inference is needed. Managed
session labels are unused synthetic sentinels, not claims of native allocation.
The separate interview resource is never acquired. Main outcome and interviews
remain separate.

After independent review, use the same digest-pinned dependency closure and
isolation prerequisites as the restart canary above, with this exact command:

```sh
docker run --rm --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --user 65532:65532 \
  --tmpfs /canary:rw,nosuid,nodev,mode=1777 \
  --tmpfs /tmp:rw,nosuid,nodev,mode=1777 \
  --workdir /app/experiments/remote-composition-protocol \
  --entrypoint /usr/local/bin/node CANARY_IMAGE@sha256:VERIFIED_DIGEST \
  --import tsx src/agent-transport/preview-compose-parent.ts \
  --parent-network-none-disposable 120000 \
  > PRIVATE_EVIDENCE/compose.log 2>&1
```

Success is only `preview-compose:launch-cleanup-ok` after the expected cancelled
review, poisoned-retry refusal and provider cleanup. Poisoned verification uses
a fresh signal independent of intentional cancellation, still governed by the
original parent deadline; expiry cannot qualify as intentional cancellation. Failure is a fixed token;
readiness/cleanup stderr records remain fixed. Public Harness logging consumes
raw errors without serialization. Tests capture BOTH child streams plus close
code/signal and evaluate fixed-output predicates without printing unexpected text.
Direct invocation without admission fails before native work. Ordinary tests
exercise real filesystem bootstrap and acquisition, rejecting at a controlled
start guard before any native spawn. The provider is not a production isolation
mechanism; parent attestation is not container attestation. Native execution,
adapter cleanup, bridge environment semantics and process contracts require
independent review and parent evidence. Populated history, submission settlement,
model execution and native interview isolation remain unqualified.

## Main outcome versus interviews

The workflow owns its main implement/check/review/integrate result. Call
`interview` later, at most once per role, in separate no-tools sessions. Interview
text is retrospective only, never a replacement for Review or a main gate.
Interview errors do not rewrite a previously returned main result. A new
interview receives the run ID and role, not the original conversation history or
recorded outcome. Substantive outcome-aware retrospection remains unqualified
without an explicit parent-owned outcome-context handoff.

## Offline qualification

Run installed commands separately from the experiment directory (no package
scripts or install required):

```sh
./node_modules/.bin/tsc --noEmit
./node_modules/.bin/tsx --test src/agent-transport/preview*.test.ts src/local-runner/develop/host.test.ts
```

Tests dispatch actual public SDK MCP tools through its resolved MCP client and
in-memory transport, and actual TanStack tools through `createToolBridgeCore`.
The submission tests double native query and Harness session/turn seams.
`preview-route.test.ts` additionally drives the **installed SDK query** with
memory-only child streams and inspects actual `--session-id` versus `--resume`
launch arguments, without starting any executable. It checks conflict rejection;
controlled-spawn tripwires verify model/fallback overrides cannot reach SDK
spawn or factory query dispatch for main and interview identities, while accepted
turns emit exactly one explicit model and no fallback. Preview repair tests check new creation, exact continuation, independent new
interview and no replay after failed creation. These do not prove native CLI
persistence or server-side resume. They exercise a
repair cycle, independent review, separate interview, stale operation/session,
wrong candidate, strict inputs, duplicate calls, text-only output, failed and
unsettled turns, discarded repair history, cancellation and absent provisioning.
Both interview paths are exercised: tests inspect Claude's empty native tools,
allow-list and MCP servers plus denying permission callback, and the review
Harness's empty tool set. OpenCode adapters in tests are real unstarted
`opencodeText` instances, not empty adapter sentinels.

Observation boundary: arguments reaching the SDK public `tools/call` handler
are covered, including missing/malformed arguments and unknown tool names.
Standard optional MCP `_meta` is accepted separately as an object (including
empty metadata and Claude's `claudecode/toolUseId`). It is never merged into
arguments, compared as identity, retained as evidence or allowed to override the
trusted binding. Tool arguments remain strict; unknown tool names return errors
and invalidate admission rather than being silently ignored. Actual MCP client
regressions cover positive metadata calls, both malformed argument orders with
metadata, metadata authority spoofing and unknown tools.

Malformed protocol metadata can be rejected by the installed MCP protocol layer
before the handler: an exploratory string-valued `_meta` call timed out without
host observation, so it is not claimed as an admission-visible failure.
Invalid JSON/JSON-RPC rejected before that handler and OpenCode native-local
validation that never dispatches a host call are not visible at these seams.
Such failures cannot manufacture a result when the host has no valid receipt
(missing evidence fails closed), but this module cannot certify absence of an
unobserved attempt alongside a valid receipt. A worker requiring that stronger
whole-native-turn property must not enable live use until it supplies complete
native request/error observation; no such qualification is claimed here.

These are controlled integration checks, not live model, native permissions,
filesystem containment, persistent resume, HTTP bridge or end-to-end develop
qualification. No agent, credential, Docker, network or develop example is used.
