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
  resume ID/model, cancellation and public SDK MCP submission server. It adds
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

## Main outcome versus interviews

The workflow owns its main implement/check/review/integrate result. Call
`interview` later, at most once per role, in separate no-tools sessions. Interview
text is retrospective only, never a replacement for Review or a main gate.
Interview errors do not rewrite a previously returned main result.

## Offline qualification

Run installed commands separately from the experiment directory (no package
scripts or install required):

```sh
./node_modules/.bin/tsc --noEmit
./node_modules/.bin/tsx --test src/agent-transport/preview.test.ts
```

Tests dispatch actual public SDK MCP tools through its resolved MCP client and
in-memory transport, and actual TanStack tools through `createToolBridgeCore`.
Only native query and Harness session/turn seams are doubled. They exercise a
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
