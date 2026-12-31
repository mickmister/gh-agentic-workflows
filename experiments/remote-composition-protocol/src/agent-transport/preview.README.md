# M4 preview: typed native role execution

`preview.ts` exports `createPreviewAgents(provision)` and the single readable
`previewRoles` configuration. This is a worker-owned dependency for the native
TanStack develop workflow, **not** an engine, workflow journal, CLI, sandbox or
model launcher. No historical paths change.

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
