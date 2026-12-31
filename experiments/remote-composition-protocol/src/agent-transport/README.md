# Native transport qualification — M1a task-0r5z.2.1 repair

Separate executable `qualify-live.ts`; native TanStack Harness and installed
first-party `@tanstack/ai-opencode` 1.2.1. Spec Kit is bootstrap scheduling, parent
is planner/reviewer. No workflow engine, Pi/Codex substitution, R2/UI work or
integration. `../development-pilot/develop.example.ts` was inspected, never run or
edited. OpenCode is evaluated for GPT before any custom Pi transport.

## Ordinary native configuration

`qualification.ts:qualificationRole` contains the complete readable configuration:

```ts
adapter: opencodeText('qualification/gpt-6.1-sol', { directory: '/workspace' })
systemPrompts: ['You are the author. Read AGENTS.md …']
middleware: [withSandbox(sandbox)]
plugins: () => [continuity]
tools: [toolDefinition({ name: 'submit_author', inputSchema: z.toJSONSchema(submissionSchema) })
  .server<HarnessRunContext>((args, ctx) => boundary.accept(/* host bindings */, args))]
```

Actual tools bind host role, tool name and `ctx.context.run.runId`, never
model-supplied authority. Strict schema and active operation/session/phase checks
reject duplicates, stale calls and final-text substitutes. The native MCP bridge
passes actual call arguments to server execution; receipts preserve parsed payload,
role, tool, operation ID and native session ID.

Two independent owned workspaces compare `submit_author` versus `submit_auditor`
and distinct AGENTS.md file skills. Each marker is independently generated from
32 cryptographically random bytes, **non-secret**, expected only host-side and
delivered to the agent exclusively in its file skill. Advertised tool schemas
contain a bounded string, not marker choices. Instructions/prompts contain no
expected marker. Successful submission supports file-skill loading, not general
SKILL.md catalog discovery; resume can reread AGENTS.md, so marker recall alone
is not memory proof.

## Evidence and lifecycle repairs

Set `QUALIFICATION_EVIDENCE_ROOT` to an existing absolute, owned directory with no
group/other permissions. No developer-specific default exists. Each invocation
uses exclusive `mkdtemp` output (0700); JSON writes use `wx`, mode 0600 and flush.
Each main/resume turn saves a separate snapshot before later work. Before any
follow-up, exclusive `main.json` captures outcomes **and** native session IDs,
operation IDs, typed receipts and ordered events. Snapshots are deep copies.
Interview probes write separate files and cannot replace main evidence. These
are continuation probes, not independent qualitative reviews. A failed main
snapshot write prevents interviews; cleanup still runs.

Final evidence, host close and every registered sandbox destroy start independently
through `attemptCleanup`. One rejection cannot skip another action. Failures are
reported by fixed labels only, not exception payloads; cleanup failures force a
nonzero CLI result. Destroy registration precedes host.open. With `reuse:'thread'`,
`sandbox.key({threadId,runId:'cleanup'})` equals the main key: installed
`ai-sandbox/src/sandbox.ts` selects thread ID, sandbox ID, provider and workspace,
not run ID. Snapshotting is disabled. Upstream destroy can silently swallow some
Docker failures; best-effort completion is not independently verified removal.
Supervisor SIGKILL/hard runner loss can still leak containers.

## Secret propagation and routing — inspected, offline regression tested

Use **INFERENCE_API_KEY**, consistent with the Varlock endpoint convention; no
INFERENCE_KEY alias. Optional CF_ACCESS_CLIENT_ID/CF_ACCESS_CLIENT_SECRET must be
paired. Workspace `opencode.json` contains `{env:INFERENCE_API_KEY}` and header
references only, never secret values. No auth files, host mounts or ambient
provider fallback. Parent supplies a credential-free image; only explicit values
are forwarded. HOME/XDG config/data/cache use `/qualification-home`; actual owned
cwd is `/workspace` in each fresh container.

Inspected installed `@tanstack/ai-sandbox-docker/src/provider.ts` and `handle.ts`:
container creation supplies Docker API **Env metadata**; `handle.env.set` retains
values in memory; `envArray` forwards them as exec **Env**, separate from
`Cmd: ['sh','-c',…]`. This is NOT shell `export KEY=secret` or `docker exec -e`
argv. `@tanstack/ai-opencode/src/process/sandbox-server.ts` forwards bridge
OPENCODE_CONFIG_CONTENT (including its ephemeral MCP bearer) as spawn env.
The regression drives that actual installed server launcher through the actual
DockerHandle to a fake Docker API boundary, asserting fabricated endpoint and MCP
secrets are absent from Cmd and present only in Env. No daemon/model is involved.
The regression also found that passing raw Zod directly to the MCP core advertises
an empty object schema. The role now supplies concrete `z.toJSONSchema` while the
host independently parses using Zod. No upstream argv-injection blocker was found
on this path; do not replace it with
shell exports, workspace secret files or CLI `-e KEY=value`. Docker daemon users
and process-environment readers remain trusted and can see credentials.

Routing: provider publishes OpenCode 4096 on host loopback using a random host
port; adapter `ports.connect` reaches that mapping. The MCP bridge uses
`host.docker.internal` with provider host-gateway mapping and a host listener
reachable from containers. These source-grounded routes are **not live-tested**;
Docker/firewall policy may block them. No fallback is configured.

## Build a pinned OpenCode runtime without an existing custom image — NOT RUN

`OpenCode.Dockerfile` accepts the already-present digest-pinned Ubuntu image and a
parent-obtained, reviewed Linux OpenCode **standalone executable**. Parent chooses
an exact OpenCode release compatible with CPU/libc and independently authenticates
its SHA-256 (do not trust a hash obtained only alongside an untrusted download).
There is no invented version/digest or automatic latest fetch. Build context must
contain only these two non-secret files; do not use the repository as context.
No runtime host mounts, package-manager install scripts or auth are needed.

```sh
set +x
: "${UBUNTU_IMAGE:?existing ubuntu@sha256 digest required}"
: "${OPENCODE_BINARY:?absolute verified Linux executable path}"
: "${OPENCODE_SHA256:?independently verified 64-hex sha256 required}"
BUILD_ROOT=$(mktemp -d)
cp /absolute/path/to/src/agent-transport/OpenCode.Dockerfile "$BUILD_ROOT/Dockerfile"
cp "$OPENCODE_BINARY" "$BUILD_ROOT/opencode"
docker build --pull=false --network=none --build-arg UBUNTU_IMAGE="$UBUNTU_IMAGE" \
  --build-arg OPENCODE_SHA256="$OPENCODE_SHA256" \
  --iidfile "$BUILD_ROOT/image-id" "$BUILD_ROOT"
# Read only the non-secret image ID; fixture accepts immutable local sha256 IDs.
QUALIFICATION_IMAGE=$(head -n 1 "$BUILD_ROOT/image-id")
export QUALIFICATION_IMAGE
```

Build verifies binary bytes but does not execute them or qualify dynamic libraries.
Parent must validate image integrity and runtime prerequisites before admission.
The selected openai-compatible provider may need runtime provider-package cache
or network access; a dependency/bootstrap failure must be reported, not silently
switched to another endpoint/provider. Keep build and runtime credentials separate.

## Parent-only GPT fixture — NOT RUN

From the experiment directory, with clean disposable Docker runner:

```sh
set +x
: "${INFERENCE_BASE_URL:?endpoint API prefix, usually /v1}"
: "${INFERENCE_API_KEY:?explicit endpoint key required}"
: "${QUALIFICATION_IMAGE:?immutable clean image ID or digest reference required}"
: "${QUALIFICATION_EVIDENCE_ROOT:?existing private absolute directory required}"
export INFERENCE_BASE_URL INFERENCE_API_KEY QUALIFICATION_IMAGE QUALIFICATION_EVIDENCE_ROOT
# If required, export both CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET.
./node_modules/.bin/tsx src/agent-transport/qualify-live.ts --parent-approved-live
```

Never enable tracing, dump env/config/session payloads, or expand secrets into
argv/prompts/logs. Output includes compact status, cleanup labels and private
attempt path. Raw native sessions are not exported and disappear on container
destruction; no transcript or private reasoning is requested. Compact events
record admission, selected native stream events, session observation, tool receipt
and terminal status. This is evidence collection, not production qualification.

## Exact public capability gaps

* Installed OpenCode adapter `adapters/text.ts` uses native sessions, MCP bridge,
  `opencode.session-id` events and public sessionId model option. Missing sessions
  can silently create replacements upstream; fixture rejects changed identity.
* No exposed native mid-turn steering primitive. Turn cancellation uses abort;
  a terminal turn followed by send is **interrupt continuation, not steering**.
  Queue/cancel quiescence is not qualified. `process/server.ts` waits for idle with
  a 2-second fallback: completion is not proof of remote quiescence.
* `adapters/projection.ts` warns/skips named/git skills/plugins. Supported fileSkill
  AGENTS.md loading is documented there and in installed `ai-sandbox/src/bootstrap.ts`
  and `workspace.ts`. Do not infer modern skill paths from assumed APIs.
* No journal/attach recovery. Harness 0.10.0, AI 1.16.0 and sandbox 1.7.4 use
  in-process memory persistence in this fixture. Host restart recovery unqualified.
* Claude remains in scope. ACP 1.2.3 public startAcpSession exposes prompt/cancel/
  dispose/sessionId/resumed, not extension requests or host tool dispatch. Claude
  ACP 0.16.2 uses bundled native SDK 0.2.44 interrupt, not native steering.
  Next focused option: explicitly pin direct first-party Claude SDK, inspect its
  settings/skill paths and bind SDK MCP calls to the same validator; qualify native
  IDs, input ordering and interrupt behavior. No silent Pi/Codex substitution.

Parent-only Claude **ACP smoke**, not host-tool/session qualification:

```sh
set +x
: "${CLAUDE_CODE_OAUTH_TOKEN:?supply direct OAuth only}"
: "${QUALIFICATION_EVIDENCE_ROOT:?private absolute directory}"
export CLAUDE_CODE_OAUTH_TOKEN
PROBE_ROOT=$(mktemp -d "$QUALIFICATION_EVIDENCE_ROOT/claude-XXXXXX")
mkdir -p "$PROBE_ROOT/home" "$PROBE_ROOT/work" "$PROBE_ROOT/config"
HOME="$PROBE_ROOT/home" CLAUDE_CONFIG_DIR="$PROBE_ROOT/config" \
  AGENT_PROBE_CWD="$PROBE_ROOT/work" \
  ./node_modules/.bin/tsx src/agent-transport/cli.ts --live claude
```

Existing process.ts allowlists direct OAuth/HOME/config/PATH; no API key replacement.
Run only on a disposable runner without ambient auth mounts. No live models were
launched for implementation or repair; do not run develop.example.ts.

## Diagnostic repair (M1a)

The parent's OpenCode 1.19.6 observation (completed turn, zero host receipts) is
**not** a successful qualification and does not identify the observed tool.
Installed source inspection found a concrete context gap: AI 1.16.0 constructs
adapter stream options with `capabilities` but without `context`; OpenCode 1.2.1
passes `options.context` to its MCP provisioner. A valid bridged call can therefore
fail before the old host validator accesses `ctx.context.run.runId`.
`boundBridge` now captures trusted per-turn middleware context during setup and
injects it through the public `ToolBridgeProvisionerCapability`. It does not trust
model-supplied IDs. A real Harness turn with simulated native stream and actual MCP
core verifies `operation.id === middleware/context.run.runId`, error dispatch,
completed receipt and original-session continuation. This is not a live adapter proof.

Native MCP names are `tanstack_submit_author` / `tanstack_submit_auditor`; installed
translation strips that prefix only for registered tools. Permissions now allow
those exact names, not a wildcard, and native read only for `/workspace/AGENTS.md`
(or its relative spelling); all other native operations remain denied. The custom
permission handler preserves that narrow policy and records only allow/deny and a
fixed-allowlist tool identity. This fixes the previous blanket denial of native
reads without enabling shell, network, arbitrary file access or writes. OpenCode
1.19.6 effective path matching and automatic AGENTS loading still need a parent
rerun; do not weaken permissions based on an unknown tool event.

`INFERENCE_BASE_URL=https://host/prefix/chat/completions` (also with trailing slash)
is normalized to `https://host/prefix`. Supply the API base, not a completion path,
when possible. Existing URL validation, explicit auth and isolated HOME remain.

Evidence adds stage-only `TOOL_CALL_START`, `RUN_ERROR`, bridge-execute and fixed
validation-rejection categories. Tool names are exact allowlist matches (including
known MCP spellings), otherwise `unknown`. Unknown IDs, model/provider text,
arguments, permission titles and header values are never copied into diagnostics.
Successful receipts retain their existing private host-bound evidence. The Claude
ACP CLI now emits sanitized session/prompt/permission/cancel/dispose stages and
unknown tool observations, including startup failure before a probe exists. ACP
titles are not reliable tool identities and remain discarded. These stages do not
implement Claude host tools or qualify direct SDK behavior.

For the verified local OpenCode 1.19.6 runtime, parent must still check its standalone
binary/library compatibility, writable isolated HOME/config, `serve` startup,
4096 routing and provider bootstrap on the disposable image. No runtime execution,
Docker, provider calls or credentials were used for this increment. Two native
RUN_STARTED events are not two host receipts; RUN_FINISHED alone is not admission.
Main immutable evidence remains separate from later interviews.

## Sanitization blocker repair

The ACP CLI now runs SDK/session work in `probe-worker.ts`, supervised by
`containment.ts`. Dependency stdout and stderr are connected to ignored OS streams,
not forwarded or retained. Only reconstructed fixed-allowlist stage/tool IPC events
cross into the host; exceptions and success/failure payloads do not. No global
console monkey-patches are used. The worker uses the installed `tsx/esm` loader
(Node strip-only mode cannot parse existing parameter properties), an explicit
environment, and an owned Linux process group. The agent shares that group so
signal/deadline supervision can kill the tree. The 45-second supervisor deadline
is a smoke-command bound, not a product capability limit. Direct callers of
`openProbe` are low-level and **not** an output-containment boundary; use the CLI
for parent-admitted live smoke runs. Dependency debug text is intentionally lost.

`containment.test.ts` uses actual installed ACP SDK transport handling, not mocked
loggers: synthetic unknown response IDs and malformed notifications/messages reach
stdout/stderr in an uncontained control; the same fixture behind the supervisor
produces safe stages with no sentinel in captured stdout/stderr. Neither path
launches an agent. A worker loader failure also returns only a fixed failure result.

OpenCode result diagnostics record `tool-result-success`, `tool-result-error`,
`tool-result-interrupted` or `tool-result-indeterminate` from actual
`TOOL_CALL_RESULT` chunks. Installed translation marks failures with
`state: 'output-error'`. Its `synthesizeUnresolvedResults()` also emits the exact
content `{"status":"interrupted"}` without state on both completion and exception
paths. That exact marker is recognized transiently and never classified as success;
no content is retained or parsed. A native output identical to the marker is
conservatively labeled interrupted too. Unexpected states are indeterminate,
not success. Ordinary state-less non-marker results retain the adapter's normal
success classification; none of these labels proves semantic tool success. An ephemeral per-operation call-ID map correlates allowlisted identities
from starts; unmatched, conflicting or previous-operation IDs cannot gain an
identity. Raw call IDs never enter diagnostic evidence and maps are discarded at
turn completion. The real Harness regression streams ordinary success/error and
the exact synthesized interruption shape for read, submission and unknown tools,
plus indeterminate states, unmatched results and cross-operation stale IDs. It checks
safe identity/category evidence and absence of synthetic payloads/IDs. Result
success is not a host receipt or proof that a qualification turn succeeded.

These repairs preserve file-only markers, host authority, original-session checks,
immutable main snapshots and independent cleanup. Actual OpenCode 1.19.6 runtime,
permission matching, endpoint compatibility and Claude native SDK remain pending
parent review and separately approved live execution. No live execution was used.

## Claude ACP failure diagnostic slice

The observed `session-ready` then `prompt-failed` does not identify a provider
cause. Installed ACP 0.16.2 `acp-agent.js` passes `executable: process.execPath` to
SDK 0.2.44, whose default executable payload is its bundled `cli.js`. It translates
SDK execution errors into ACP internal errors, often losing structured causes;
`authRequired()` is ACP code -32000. It can also resolve cancelled prompts or
non-error execution failures. Therefore transport resolution alone is not smoke
success. The standalone first-party CLI 2.1.237 is a **comparison**, not a silent
replacement for bundled SDK 0.2.44. Do not set CLAUDE_CODE_EXECUTABLE to a native
binary here: the inspected adapter still invokes it through Node.

The existing parent-only `cli.ts --live claude` now checks readability of bundled
SDK cli.js and executability of Node before starting. Worker output containment
is unchanged. Fixed failure labels are reconstructed across IPC:
`probe-deadline` (our actual timer), `supervisor-deadline` (outer worker timer,
reported only as independent `supervisor-failed`, never inferred `prompt-failed`),
`local-runtime-missing` (ENOENT), `auth-rejected` (ACP -32000 or structured HTTP
401), `rate-limited` (structured 429), `network` (specific connection/DNS errno),
`response-unverified`, or `unknown`. No matching against arbitrary error messages,
stderr or provider text occurs. An otherwise unexplained HTTP 403 stays `unknown`:
forbidden can mean authorization, policy or intermediary restrictions rather than
rejected credentials. ACP generic -32603 stays unknown even if its text
mentions auth, timeout or network. Structured HTTP/errno classifications are only
available when preserved by the dependency; the live path may still report unknown.
An existing but incompatible binary, missing shared library, unwritable config or
read-only runtime failure cannot be distinguished safely from generic SDK failure.
No current observation establishes those causes.

Smoke acceptance now requires `end_turn`, zero observed tool calls and streamed
text exactly `PROBE_OK`. Comparison is incremental; no response text is retained.
Cancellation, empty response and textual failure cannot be reported as successful
smoke. Both probe startup and prompt deadlines retain their real deadline label.
The outer supervisor spans worker loading, initialization, prompting and cleanup;
expiry does not establish whether a prompt began or failed. Existing stage events
remain evidence of the last observed progress. Isolated synthetic process tests
cover expiry before prompt admission and after successful prompt completion during
stalled cleanup, without introducing an unsupported prompt-failure transition.
This does not qualify host tools, resume, cancellation quiescence or native SDK use.

### Parent-only standalone CLI control (not executed by workers)

After separate approval, inside the same disposable non-root image with **only**
explicit PATH, writable empty HOME, CLAUDE_CONFIG_DIR and direct
CLAUDE_CODE_OAUTH_TOKEN already injected into its environment (not shell arguments),
use the verified absolute standalone **2.1.237** executable. No ambient auth mounts
or API-key substitutions. Empty cwd and private evidence directory must be owned
by the runner. First verify its version without credentials; then run this control:

```sh
# Parent substitutes audited absolute paths; existing umask/private directory.
umask 077
cd /owned/empty-cwd
/verified/claude-2.1.237 -p --output-format json --tools '' \
  --strict-mcp-config --setting-sources '' --no-session-persistence \
  'Reply with PROBE_OK only. Do not use tools or access files.' \
  > /private/evidence/claude-control.json 2> /private/evidence/claude-control.stderr
control_exit=$?
printf 'control_exit=%s\n' "$control_exit"
```

Output files are private raw evidence, never public logs. Parent must independently
verify exit 0, JSON `type: result`, `subtype: success`, `is_error: false`, and result
exactly `PROBE_OK`; do not publish its raw result/errors/IDs. A shell deadline or
CLI exit alone is not successful response evidence. Do not reuse filenames across
attempts. This control bypasses ACP and the old bundled SDK, so differences narrow
the runtime/version surface but do not diagnose the original cause conclusively.
A direct pinned first-party SDK qualification remains a later, separate option.

## Separate first-party SDK/native executable qualification

`claude-sdk-live.ts` is a separate parent-only fixture, not an ACP fallback or an
OpenCode change. Exact direct SDK pin is **0.2.44**, already installed transitively;
no assumed CLI/SDK version pairing and no claim that 0.2.237 exists. Public installed
SDK types support `pathToClaudeCodeExecutable`, `spawnClaudeCodeProcess`, SDK MCP
servers, `resume`, `interrupt()` and `close()`. Installed launch implementation
detects native executable paths. The fixture additionally checks the launch command
against the explicit audited native path and uses a no-shell spawn with the exact
environment allowlist. A separate trusted snapshot is captured before `query()`;
the SDK receives a different copy because 0.2.44 mutates its input environment
with CLAUDE_CODE_ENTRYPOINT. The spawn callback ignores those mutations. Native stderr and all
worker stdout/stderr remain discarded. OAuth is environment-only, never argv.

Parent supplies writable **empty isolated** HOME, CLAUDE_CONFIG_DIR and owned cwd,
explicit PATH and direct CLAUDE_CODE_OAUTH_TOKEN through secure container environment
injection. No auth mounts. Parent verifies executable version **2.1.237** and image
compatibility beforehand without credentials. With those environment variables and
`CLAUDE_NATIVE_EXECUTABLE=/verified/claude-2.1.237`, `CLAUDE_SDK_CWD=/owned/empty-cwd`:

```sh
./node_modules/.bin/tsx src/agent-transport/claude-sdk-live.ts --parent-approved-live
```

Worker has a 90-second outer process-group supervisor, not a product limit. Its
native process shares the group; query close is attempted in each turn's finally,
and the outer supervisor kills the process group independently. Hard supervisor
termination does not prove graceful native cleanup. Parent independently checks
container/process removal. Only fixed existing stage labels cross IPC; sealed turns use prompt-completed.
Rejected submissions return MCP tool errors and do not emit permission-denied:
submission validation is not a permissions decision. A nonzero exit
means qualification failed, even if an earlier turn completed.

TanStack `toolDefinition` supplies typed host execution; first-party SDK
`createSdkMcpServer` plus its public MCP `registerTool` expose it as
`mcp__qualification__submit_author`. Registration uses a full strict Zod v3 object
(the SDK's compatible public schema type), not SDK `tool(schema.shape)`, which
would strip extra original fields before the host could reject them. Independent
strict Zod v4 host validation remains in place. Operation IDs
and role are bound in trusted closures, never model input. Calls remain pending
until stream exhaustion, one successful result, exact PROBE_OK and exact observed
native session. Runtime JSON is validated independently of SDK TypeScript types:
init requires a nonempty string session; result requires subtype success,
`is_error === false`, string response and nonempty string session. Missing or
malformed indicators, duplicate init and any post-result message fail closed. Wrong payload/role/operation, duplicate submission, failed result
and session replacement cannot seal. Main and resume each require a new typed
submission; only the original successful session can resume. Native tools are
empty and permission requests denied. This fixture's random submission marker is
explicit prompt input, **not file-skill evidence**; existing OpenCode file-only
markers remain unchanged. No durable host receipt store is claimed.

This is a thin qualification seam, not a new orchestration engine or production
TanStack Claude adapter. Interrupt is exposed by SDK but not exercised here;
no native mid-turn steering, quiescence, durable attach or queue capability is
qualified. Offline tests exercise actual SDK in-memory MCP dispatch and authority,
plus actual `query()` parsing and environment mutation using a memory-only process
substitute. They verify the environment delivered to the spawn sink after SDK
processing, extra identity-field rejection before pending receipt, and malformed
terminal/session rejection through the worker's shared stream consumer. No model
or native executable is launched. Old SDK/new native CLI protocol compatibility,
OAuth, runtime launch, sandbox enforcement and native continuation remain live
qualification gaps. A newer direct SDK pin is a separate future decision, not a
silent substitution. The demonstrated bundled-CLI failure does not prove its cause.

## Active-turn control increment (separate from completed-turn qualification)

The parent reports successful OpenCode **1.19.6** author/auditor qualification and
successful direct Claude SDK **0.2.44** with explicitly selected native CLI
**2.1.237**. Those existing probes are unchanged. They do not establish active-turn
control. `control-live.ts` is a separate parent-only executable; no live attempt
was made for this increment and there is no fallback/provider substitution.

Installed public capability inspection:

* `@tanstack/ai-harness/src/types.ts` documents `BusyPolicy` queue (new turn after
  settlement), steer (join at next model call), reject, and `AgentRun.send`.
  A Harness input acceptance or steer label is not evidence that a remote native
  agent received input during its current model/tool loop.
* `@tanstack/ai-opencode/src/process/server.ts` exposes `prompt`, `abort`,
  `dispose`, sessionId and resumed. Its `prompt` calls SDK `session.prompt`, then
  waits for idle **or a two-second fallback**. Abort catches native errors.
  `adapters/text.ts` wires AbortSignal to this best-effort abort. The installed
  `@opencode-ai/sdk` **1.19.6** `dist/gen/sdk.gen.d.ts` also exposes `promptAsync`
  (POST prompt, immediate return), not an acknowledged mid-turn steer control.
  Concurrent POST/queue semantics, native idle after abort and fresh original-session
  receipt remain unqualified. No OpenCode control attempt is silently emulated.
* Claude SDK `sdk.d.ts:Query` exposes `interrupt()` (streaming input/output),
  `streamInput(AsyncIterable<SDKUserMessage>)`; `query` accepts an async iterable.
  This probe uses that supported streaming input form on **one query**, not a
  second query/resume or unstable v2 API. There is no invented steer method.

`control-probe.ts` registers harmless TanStack host tools through the public SDK
MCP server: `hold_active` and strict typed `acknowledge_control`. One host-bound
initial operation enters a barrier only after native init. The controller observes
active, sends interrupt, awaits its control acknowledgement, then releases the
barrier. It requires an explicit result in the original session **before** sending
continuation. No sleeps, polling-based admission, replay, automatic retry or
re-execution of uncertain tool effects. Terminal-before-control-ack races fail
closed, rather than being reinterpreted as success. If the native runtime waits
for a host tool before acknowledging interrupt, this probe may stall and fail its
outer supervision; that is an unresolved runtime capability, not queue success.

The continuation alone receives a fresh random non-secret marker. Qualification
requires **all three independent observations**: a strict typed host receipt;
an original-session, top-level native assistant `tool_use` named exactly
`mcp__control__acknowledge_control` containing that marker after continuation;
and an original-session native user `tool_result` referencing that fresh call ID,
observed **after both** the assistant call and the successful host receipt, without
an error flag and with the exact response returned by the host. The host returns
`accepted:<fresh marker>` through MCP. Native content must be that exact string or
exactly one strict text block containing it; absent, rejected, altered, extra or
ambiguous content fails closed. This response is transient, never diagnostic output. Only then can a new successful terminal with exact
CONTROL_OK qualify. The MCP callback's hard-coded operation label is admission
context, **not proof of native origin**. Receipt and assistant observation may
arrive in either order; neither alone qualifies. A premature native result
irreversibly invalidates the attempt; a later host receipt cannot repair it. Missing native evidence leaves the attempt unqualified.

Every observed SDK message must carry the original session ID, including unused
intermediate variants. Assistant/user messages must explicitly have null
`parent_tool_use_id` (no subagent), a matching message role and content array.
Acknowledgement calls and results require nonempty native message UUIDs; repeated
message UUIDs or tool call IDs from either turn fail. Every tool-result reference
in either operation must match an already observed assistant call and occur only
once. Orphaned, duplicate or reused result identities fail immediately, including
initial-operation results that previously could seed a stale continuation call. Native identity/evidence
violations irreversibly invalidate the attempt, so later original-session traffic
cannot repair a mixed-session exchange. IDs and transient parsed marker comparisons
stay in memory, never diagnostic evidence. A second init is allowed only by the
single continuation-boundary exception described below; it cannot qualify alone.
All other duplicate init, replacement sessions, old terminal UUID, initial-operation acknowledgements, extra fields, duplicate or
premature receipts and final-text-only success cannot qualify. Ordered fixed IPC
stages are `active`, `interrupt-sent`, `interrupt-ack`, `terminal`, `continued`,
`fresh-ack`, `qualified`. Only reconstructed labels cross the supervisor; raw SDK
messages, arguments, native IDs, marker and exception payloads are never logged.
A nonzero exit invalidates even an earlier qualified stage.

**Interpretation limit:** SDK 0.2.44 has no dedicated interrupted-result subtype.
The first terminal may be success or error_during_execution; both require explicit
boolean is_error and original identity. Together with interrupt control ack this
establishes observed delivery order, not independent proof of remote quiescence,
rollback, cancellation causality or native mid-turn steering. The candidate
capability is **interrupt then same-conversation continuation**, not true steer
and not queue. Qualification is not production control infrastructure or a
TanStack Claude adapter. Main outcome has no later interviews in this executable;
existing main/interview evidence paths remain separate and unchanged.

### Exact parent command (not run here)

Use the same audited isolated runtime/environment admission as `claude-sdk-live.ts`:
empty owned HOME/config/cwd, explicit PATH, direct OAuth injected securely into
environment, no ambient auth mounts, explicit audited executable. Do not dump env,
config or sessions. Parent selects a new private attempt directory under its
approved evidence root; never overwrite a prior attempt. From experiment directory:

```sh
set +x
umask 077
# Parent has securely injected HOME, PATH, CLAUDE_CONFIG_DIR,
# CLAUDE_SDK_CWD, CLAUDE_NATIVE_EXECUTABLE and CLAUDE_CODE_OAUTH_TOKEN.
# ATTEMPT is a fresh existing private directory, not a credential value.
./node_modules/.bin/tsx src/agent-transport/control-live.ts --parent-approved-live \
  > "$ATTEMPT/control-stages.jsonl" 2> "$ATTEMPT/control-status.stderr"
control_exit=$?
printf 'control_exit=%s\n' "$control_exit"
```

The inherited 90-second process-group supervisor is a bootstrap-command bound,
not a product deadline. Dependency stdout/stderr are discarded; query close is
attempted in finally and the supervisor independently kills the owned group.
Hard termination is not graceful cleanup proof; parent verifies process/container
removal. No credentials, Docker, external requests, executable agent or live
models were used in offline tests. The real SDK memory-process test verifies
interrupt wire control precedes the second user message on one query, combining
actual MCP dispatch with native assistant/tool-result observations. Additional
regressions reproduce replacement-session assistant acknowledgement followed by
an original-session terminal, stale calls, subagent/missing identities and missing
native or host evidence. Regressions also cover initial orphan result references,
matched initial call/result reuse, premature native results before host receipt,
and contradictory or missing native result content. Positive MCP and SDK tests
forward the actual host MCP response into native result evidence rather than
inventing a successful response independently. None substitutes for a native live run; the memory peer
is not evidence of native interrupt semantics. SDK 0.2.44 declares user UUID as
optional: this probe deliberately requires one on acknowledgement results, and
requires explicit native tool-result output. If the selected CLI omits that UUID
or output, transforms the successful response into an unrecognized shape, uses
another tool spelling, or delivers the result before assistant observation or
successful host receipt, it fails closed. Parent must report this capability unqualified, not
weaken checks or infer identity from the MCP closure.

## Control continuation tracing (diagnostic increment)

Parent reports the approved SDK 0.2.44 / native CLI 2.1.237 attempt reached
`active → interrupt-sent → interrupt-ack → terminal → continued → prompt-failed`
with no `fresh-ack`. This establishes neither the cause nor successful continuation.
That diagnostic increment made no live attempt. The later parent trace reached
`control-input-sent → control-reject-repeat-init` and completed close. This now
motivates only the narrow boundary compatibility below; identity, freshness,
causal receipt and exact-response checks remain strict, with no retry or replay.

`control-run.ts` shares the actual live control lifecycle with synthetic supervisor
tests. `control-diagnostic.ts` owns a fixed label allowlist, reconstructed by
`containment.ts`. No native strings, IDs, argument shapes, prompts, errors or
provider responses become diagnostic fields. Labels describe checks, not causes:

* `control-native-init`, `control-native-ack-call`, `control-native-ack-result`
  indicate successful native observations. `control-input-sent` means the host
  input channel accepted continuation, **not** proof of native delivery.
* `control-native-reinit` identifies the single permitted second system:init:
  it must be the next native observation after successful continuation input send,
  have exactly the original session and a fresh valid native UUID, and precede
  all continuation work, host dispatch or receipt. It preserves every existing
  message/call/result ID and receipt state; it is not success or evidence of ack.
  Re-init UUID syntax is exactly 8-4-4-4-12 hexadecimal digits with hyphens,
  without whitespace, braces or compact alternatives (the SDK's Node crypto.UUID
  representation). Uppercase and lowercase hex are equivalent identities: valid
  UUIDs from every earlier observed message kind are stored canonically, not just
  init UUIDs. Fresh valid uppercase UUIDs are accepted; case changes cannot make
  an old UUID fresh. Other message variants retain their existing nonempty-ID
  admission requirements, with valid UUID identities canonicalized as well.
  The no-repeat path remains supported. `control-reject-reinit-session` identifies
  a missing/conflicting session before boundary admission; `control-reject-reinit-uuid`
  identifies a missing, malformed or stale UUID in an otherwise eligible window.
  `control-reject-repeat-init` rejects premature, third or late init, even in the
  original session. The window never reopens; input send failure never arms it.
  `control-reject-init-shape`, `control-reject-session`, `control-reject-subagent`
  and `control-reject-uuid` distinguish invalid init, identity/parent violations
  and malformed/reused UUIDs without exposing their values.
* `control-reject-message-shape` / `block-shape` (with the same `control-reject-`
  prefix) distinguish malformed content containers from malformed blocks.
  `control-reject-call-identity`, `ack-call`, `result-identity`, `result-order`,
  `result-error`, `response-shape`, `response-content`, `late-result` distinguish
  native call admission, orphan/reused results, causal order, error flags,
  missing/unrecognized response shape, contradictory response and a known initial
  call result arriving after continuation. All use the `control-reject-` prefix.
* Terminal gates emit `control-reject-terminal-shape`, `terminal-kind`,
  `missing-host`, `missing-call`, `missing-result` or `final` (same prefix).
  `control-reject-invalidated`, `admission`, `host-ack`, `malformed`,
  `after-terminal` cover already-invalid attempts and other rejected admissions.
* `control-host-dispatch` precedes an MCP callback; `control-host-tool-failed`
  reports its generic failure, not raw schema errors. SDK MCP schema rejection
  before callback dispatch may instead produce no dispatch label.
  `control-permission-denied` means the existing deny policy was invoked; names,
  permission titles and arguments are not retained.
* `control-stream-failed` identifies iterator.next() throwing, distinct from a
  validator rejection. `control-stream-ended` identifies exhaustion, which still
  fails without qualification. `control-interrupt-failed`, `control-input-failed`,
  `control-setup-failed` identify those host lifecycle failures without classifying
  provider/auth causes. `control-worker-start` marks admitted worker entry.
  `control-close-start/completed/failed` distinguish cleanup attempts. Completed
  close is not independent remote cleanup proof. Outer supervisor expiry retains
  its separate existing deadline label, a command bound only.

The first invariant violation permanently invalidates native evidence. Multiple
labels can follow (cleanup, generic prompt-failed); parent should examine ordered
labels, not reinterpret a later cleanup result as continuation success. Runtime
SDK failures remain generic; no exception-message matching or speculative fix.
Raw SDK stdout/stderr remain discarded by the process-group supervisor.

`control-trace.test.ts` exercises both no-repeat and valid boundary-reinit paths
through the shared lifecycle and actual supervisor. Negative cases include missing
or stale reinit UUID, malformed nonempty UUID, case-reused init/terminal UUID,
mixed session, premature/third/late init, init after native
call or host receipt, and init-only stream exhaustion. None can qualify. Probe
regressions check input-send admission and that reinit does not reset ID history.
The same supervisor tests also send synthetic late initial result, mixed
session, UUID reuse, payload shape, contradictory response, iterator failure/end,
interrupt failure and close failure through the **actual supervisor**, requiring
fixed received labels and failed status. A successful synthetic control captures
actual parent stdout/stderr and verifies that injected private sentinel payloads
and IPC extras never escape. These are offline diagnostic-boundary tests, not
native compatibility or control capability evidence. Existing strict control and
SDK/MCP regressions remain; the separate parent-only command above is unchanged.

## OpenCode active-control route (parent-only, currently unqualified)

`opencode-control-live.ts` is separate from completed-turn `qualify-live.ts` and
Claude control. It uses native TanStack Harness, the installed OpenCode adapter,
`boundBridge()` and the same sandbox/endpoint isolation primitives as the working
qualification. It does not substitute a direct SDK implementation or a queue for
native steering. Target native executable: parent-verified OpenCode 1.19.6 in a
clean digest-pinned image. Parent reports Claude interrupt/continuation passed
live twice; that evidence does not qualify this different adapter route.

**Observed installed gap:** `@tanstack/ai-opencode` 1.2.1
`src/adapters/text.ts` attaches an external abort signal to `session.abort()` but
exposes no native abort response. `src/process/server.ts` swallows abort failures
and does not inspect the SDK abort boolean; its prompt waits for `session.idle`
or a two-second fallback. `src/stream/translate.ts` suppresses `session.idle`.
The installed `@opencode-ai/sdk` 1.19.6 declares an abort boolean and session-status
API, but the public TanStack adapter does not expose its client/server handle or
native event subscription. Local completion therefore cannot prove native idle.
The offline translator regression demonstrates that with-idle and without-idle
inputs produce the same public event types, including RUN_FINISHED.

The runnable probe waits for an actual empty-schema `hold_active` host MCP call
bound to the original-session Harness operation. Only then does it call
`turn.cancel()` once. Fixed labels distinguish `oc-active`, `oc-interrupt-sent`,
`oc-cancel-accepted` (Harness receipt, **not native ack**), and
`oc-local-terminal` (settled local operation, **not remote quiescence**).
`oc-native-idle-unobservable` ends the route unqualified after local cancellation.
Early completion, malformed/mixed session, stale/repeated barrier, rejected cancel
or setup/run failure also fails closed. There is intentionally no continuation,
fresh typed acknowledgement tool or success exit: admitting those without native
idle would violate the required boundary. Do not treat this as a failed native
abort or proof of unsupported native capability; it is a public observation gap.

### Exact parent command (not run by worker)

Use the audited clean Docker image/runtime admission from completed-turn
qualification, securely supplied `INFERENCE_BASE_URL`, `INFERENCE_API_KEY`, paired
optional CF Access variables, explicit PATH/HOME and `QUALIFICATION_IMAGE` digest.
No ambient host config, auth mounts or provider fallback. Never print secrets.
From the experiment directory with a fresh parent-owned private ATTEMPT directory:

```sh
set +x
umask 077
./node_modules/.bin/tsx src/agent-transport/opencode-control-live.ts --parent-approved-live \
  > "$ATTEMPT/opencode-control-stages.jsonl" 2> "$ATTEMPT/opencode-control-status.stderr"
printf 'control_exit=%s\n' "$?"
```

Expected exit is nonzero (unqualified), even if local cancellation settles.
Dependency stdout/stderr are discarded by the actual supervisor; only fixed
allowlisted IPC stages escape. `oc-close-completed` means host-close and sandbox
destroy calls returned, not independent cleanup proof. Cleanup attempts are
independent. Parent must verify container removal even after the 90-second
bootstrap supervisor kills the process group: hard termination can leave a
container, and this bound is not a product deadline.

Next correction requires a supported native TanStack observation seam for causal
abort response and original-session idle, with no timer substitute. Only after
both explicit terminal and fresh native idle evidence may a future increment
admit same-session continuation and independently correlated fresh typed host
acknowledgement, successful native tool result and final terminal. No speculative
adapter patch, deep-import runtime bypass, effect retry or completed-turn change
is included here. Offline tests use real Harness cancellation and MCP dispatch,
plus the shipped translator through its public export, never a native agent.

## OpenCode public observation seam follow-up

Parent reports the original probe reached the harmless barrier, cancel acceptance,
local terminal and native-idle-unobservable, with cleanup calls complete and the
container independently removed. That is evidence for the reported local route,
not qualification of native interrupt-and-continue. No additional live command
or always-failing duplicate probe is added in this follow-up.

Inspection of **exported** APIs narrows the gap; it does not establish that every
OpenCode integration lacks observations:

| Installed public API | Available | Missing for this qualification |
| --- | --- | --- |
| `startOpencodeSession(options)` | `onEvent` receives session-filtered native events, including `session.idle`; handle has `sessionId`, `resumed`, `prompt`, `abort`, `dispose` | `abort(): Promise<void>` discards the SDK result and catches exceptions. `prompt()` completion still allows the idle fallback. No injectable client/fetch in session options. |
| `startOpencodeServerInSandbox(handle, options)` | Starts one server and returns `baseUrl`, optional channel auth headers and `dispose` | No session handle or control events; configured text adapter owns this server privately. |
| OpenCode SDK 1.19.6 | `createOpencodeClient`, native events, `session.abort` boolean response and `session.status` | Not exposed by the configured text adapter. A new client could own a separate lower-level integration, but is not an observation tap into the existing control path. |
| TanStack tool bridge / middleware | Bound host operation context; sandbox, workspace projection, durability and bridge provisioner capabilities; public translated chunks | No OpenCode session/server/client capability, abort-result callback or native-event callback on `OpencodeTextConfig`. The bridge does not own native cancellation. |

These findings come from `@tanstack/ai-opencode` 1.2.1 public index and types,
`process/server.ts`, `process/sandbox-server.ts`, `adapters/text.ts`, plus the
installed public SDK declarations. The public helper can observe idle **if the
caller owns that helper invocation**; the configured text adapter does not expose
its invocation. Calling a second SDK abort would duplicate cancellation. Owning
the server/session, bridge provisioning, permissions, prompt translation and
cleanup outside that adapter would implement a replacement adapter/control
orchestrator. Neither is included or silently substituted. Polling an absent
status entry or waiting out a timer cannot substitute for causal native idle.

### Minimal upstream change (proposal, not installed support)

Keep a single adapter-owned session and abort path. Add an optional, typed native
control observation callback to `OpencodeTextConfig`, bound to the current adapter
run and native session. Forward native idle from the existing `onEvent` callback
before translation suppresses it. Change the internal abort helper to inspect the
SDK HTTP/error result and boolean: report success only on an actual successful
response with `data === true`, and report false/error as failure rather than
swallowing it. The external signal handler must forward that result exactly once;
observation must never trigger another abort. No raw provider error or payload
should leave the supervisor; public diagnostics remain fixed labels only.

An observer must register before prompt execution, retain original-session and
run identity, and permanently reject conflicting evidence. Distinguish abort
request, native response receipt, local terminal and actual same-session idle.
An idle already seen before abort must not be reused. If idle precedes the abort
response, do not relabel arrival order: retain the order and leave the stricter
post-response-idle qualification unqualified rather than polling or retrying.
Only after successful native response, explicit terminal and a subsequent actual
original-session idle may continuation be admitted. Preserve the same session
(no resume fallback), fresh continuation marker, typed bound host receipt,
independent correlated successful native tool result, and fresh final terminal.
A callback invocation or host MCP receipt alone is insufficient. A structured
terminal result that distinguishes actual idle from timeout would additionally
remove the current ambiguity; a timeout is failure evidence, never quiescence.

This proposed upstream seam would reuse native role configuration, `boundBridge`,
permissions, isolated endpoint config and existing cleanup without a second
engine. It is not implemented by this experiment. Until available, retain the
existing parent-only probe unchanged and OpenCode interrupt-and-continue
**unqualified**. Do not replay the parent attempt merely to reconfirm this gap.

`opencode-observation.test.ts` exercises the shipped exported server helper with a
synthetic sandbox provider: readiness, endpoint/channel auth forwarding and
server disposal are real helper behavior, without launching a process or making
HTTP requests. `opencode-control.test.ts` now exercises the shipped **public**
translator export, not a private source import. Its with-idle/without-idle
regression and real Harness/MCP cancellation test remain. The helper test does
not establish abort success or native delivery; SDK declarations/source inspection
are API-contract evidence, not live behavioral evidence. That helper investigation
used no global fetch patch, loopback server, private implementation import,
package edit or secret access. The later SDK transport experiment below explicitly
uses test-only fetch interception because SDK SSE ignores per-client injection.

## Parent-only native SDK causal interruption measurement

Prepared command, **not executed here** (from `experiments/remote-composition-protocol`):

```sh
./node_modules/.bin/tsx src/agent-transport/opencode-causal-live.ts --parent-approved-live
```

Parent must explicitly admit this separate SDK measurement, verify the digest-pinned
`QUALIFICATION_IMAGE` contains OpenCode 1.19.6, and supply the already audited
endpoint/environment used by prior probes. No credential values belong in argv or
captured output. Do not run it concurrently with the configured adapter or any
other probe. It is not a TanStack product fallback or qualification replacement.
The unguarded command refuses admission before spawning anything.

`opencode-causal-live.ts` reuses the isolated supervisor, fixed IPC reconstruction,
restricted environment and 90-second bootstrap command supervision. Child output
is discarded. `opencode-causal-worker.ts` uses the public TanStack Docker provider,
public sandbox server helper and host MCP bridge, then public SDK 1.19.6 resolved
from its installed public client export. It creates one new native session and
subscribes once with `redirect: 'error'`, `sseMaxRetryAttempts: 1`. It waits for
actual `server.connected` before the one asynchronous prompt. Live code never
intercepts global fetch. Native SSE's ignored injected fetch is therefore not
worked around: the real SDK uses its normal fetch against the sandbox server.

The sole permitted model remains `qualification/gpt-6.1-sol` at the existing
endpoint. Empty workspace, isolated home/XDG, disabled update/model fetching,
permission deny-by-default, no mounted native configs and one harmless host tool
are retained. Server config contains credential environment references and bridge
auth only in the server process environment; container creation receives no
credential/config environment. `createCausalSandbox` and `startCausalServer` pass
explicit server `env` through the public helper to `process.spawn`, overriding the
Docker exec default `HOME=/root` with `/qualification-home` and explicit XDG paths.
An offline test executes the actual installed public Docker provider/handle and
server helper with Dockerode I/O doubled: it checks effective exec environment,
absence of secrets in container environment/argv, and no turn-cancel ownership.
It does not run Docker or infer real process/container cleanup from doubles.
No environment-reading tools, commands, files or delegation
are allowed. The SDK's one selected user message ID binds assistant parent IDs.
Active evidence requires BOTH the host holding a fresh-marker barrier and a
same-session, same-assistant native running tool part with matching marker/call/part
IDs. Host-first and native-first delivery are supported. Updates to a bound part
are checked before variant filtering: replacing it with text, changing its owner,
call, session or tool name permanently rejects; distinct ordinary text parts are
permitted. Tool lifecycle is
monotonic: pending may become running; running cannot regress to pending; completed
or error before abort permanently rejects, even after the active promise resolved.
Abort dispatch rechecks the current running state synchronously. Removal of
messages/parts destroys the evidence chain. Nonempty user and assistant identities
must be distinct; preexisting assistant error (even without completion time),
assistant removal, and any assistant update after its terminal permanently reject,
including after provisional success. Native `session.status` is also validated:
SDK idle/busy/retry variants may occur before active work; once host hold or native
running work is observed, idle/retry contradict active evidence and permanently
reject. Busy/retry after the aborted terminal also permanently reject, even after
provisional success. Post-terminal status idle is permissible but never supplies
the required subsequent actual `session.idle` event. Neither a status nor timer
can substitute for native idle.
Only then does `nativeAbortBoundary` dispatch one nonredirecting abort. There is
no Harness adapter running alongside it, second cancellation or continuation.

`CausalObservation` requires actual abort response true, then an explicit
original-turn assistant `time.completed` with `MessageAbortedError`, then actual
same-session idle, in that arrival order. This deliberately strict terminal form
is not assumed to exist: a native version emitting a different form is rejected,
not inferred from local completion. Early idle/terminal, wrong parent/session,
conflicting tool identity, malformed envelopes, stream failure/end, false/error or
lost abort response permanently reject. No polling, timeout, replay or fallback
supplies missing evidence. SDK reconnect is disabled. Tool barrier remains held
through measurement, then cleanup releases it without another prompt/abort.

Only fixed `native-*` and `causal-*` labels leave the worker. `causal-measured`
means this narrow sequence was observed, **not continuation qualification**.
Exit zero additionally requires the observation still valid and cleanup calls
returning. Server creation has no turn cancellation signal; only final cleanup
aborts the event subscription. Reader, server process, bridge and sandbox cleanup
are attempted independently. Supervisor hard termination can still leave Docker
resources; parent must independently verify removal. Server startup failure may
leave a spawned process without a returned handle; sandbox destruction is the
independent cleanup backstop. The supervisor bounds bootstrap execution, not
product runtime or remote quiescence.

Offline tests exercise the actual SDK SSE decoder and abort request with synthetic
fetch only inside tests: positive causal sequence, host/native active provenance,
wrong parent, early idle, missing terminal, loss, lost response, false response,
duplicate host work, no duplicate abort, reader cancellation and admission/privacy.
Additional actual-SDK stream regressions cover running→completed/error/pending,
removed active parts/messages, preexisting aborted/error assistant without timestamp,
user/assistant ID collision, and terminal→nonterminal or removal after provisional
success. Rejected pre-abort histories send zero abort requests. Both legitimate
host/native arrival orders remain positive controls. No live run, native causality
or cleanup qualification is claimed. Parent live admission remains deferred until
these repairs are independently reviewed. `opencode-causal-status.test.ts` adds
actual SDK SSE/abort-transport subtests for status idle before host hold and after
active signalling, busy/retry after terminal/success, bound part type/owner/call/
session/tool replacement before dispatch and after success, malformed status, both
observation orders and unrelated text. It explicitly checks zero aborts after
pre-dispatch rejection and that status idle alone cannot complete measurement.
Local implementation self-checks are not independent review; parent owns that
review and live admission. Continuation,
fresh correlated typed acknowledgement, native successful result and final
successful terminal remain unqualified. The configured adapter gap is unchanged.

## Native SDK abort/idle boundary experiment (offline only)

`opencode-native-boundary.ts` is a small transaction observer intended to inform a
future upstream adapter fix. It receives an existing SDK client and the caller's
already identified active session; it neither establishes active work itself nor
owns a server, prompt, bridge, role, orchestrator or continuation. Caller must
attach the original native event stream **before** issuing the single abort and
report subscription errors/end through `lost()`. Fixed labels preserve arrival
order. Successful observation requires an actual HTTP-success response with
`data === true`, then a subsequent original-session idle. False, HTTP errors,
lost/malformed responses, pre-response idle, conflicting-session idle and event
loss permanently fail closed; duplicate abort calls are rejected without sending.
The abort request explicitly uses `redirect: 'error'`: automatic HTTP 307/308
POST replay is forbidden, not merely counted at the injected fetch boundary.
Redirect rejection is uncertain and cannot be repaired by later idle. Common
native event envelopes must be non-array objects with a nonempty, trimmed string
`type` and non-array object `properties` before unrelated types may be ignored.
Malformed envelopes permanently invalidate history; valid unrelated events remain
permitted. This checks the common envelope, not every variant's payload schema.
`observed()` is only abort/idle evidence, not terminal or continuation
qualification. Event loss after an observed idle also invalidates it. `close()`
ends the observer locally and never sends another effect.

`opencode-native-boundary.test.ts` executes the actual installed SDK 1.19.6 public
`./client` export. Because it is a transitive ESM-only dependency, the test resolves
that public export from installed package metadata; it imports no private SDK
implementation. Ordinary abort requests use the SDK's injected synthetic fetch.
Tests inspect method/path/count and exercise true/false, HTTP 503, lost response
and malformed JSON, with no automatic abort retry. Redirect regressions inspect
the actual SDK-generated Request policy, using a synthetic fetch that would model
POST replay if allowed; 307/308 rejection stays invalid without another request.
Positive successful-response tests assert the same redirect policy. Public SDK
SSE regressions feed malformed envelopes followed by genuine idle and verify that
idle cannot repair them, while valid connected/status events followed by idle
remain acceptable. These tests decode actual synthetic SSE transport data, not a
replica validator. The synthetic session is
already identified; no native session/config payload is accessed.

**New dependency finding:** this SDK's SSE transport does **not** use the injected
fetch. It calls global fetch and retries errors by default. Consequently a fully
per-client-injected SDK event-stream experiment is not supported by this version.
Tests use a scoped Node test mock of global fetch returning synthetic
`ReadableStream`/Response objects, restored after each test. There are no sockets,
external requests or real fetch calls. This is an explicit test-only interception,
not a production workaround or a supported injection seam. Transport tests cover
successful post-response idle, pre-response idle, wrong session, stream error,
normal end without idle, reader cancellation and one-request subscription with
`sseMaxRetryAttempts: 1`. A separate regression demonstrates the real default
reconnect using an injected no-wait sleep, verifies only one abort, and proves
later idle cannot repair lost observation history. No polling or timer expiry is
used as evidence. Normal stream exhaustion must be reported as loss by the owner;
it does not prove idle. The observer never reconnects or replays an effect.

### Server lifetime is not turn cancellation

A future adapter fix must separate the turn-cancel signal from server/subscription
lifetime. The existing adapter passes its external cancellation signal to server
startup; the Docker sandbox process implementation initiates process termination
and destroys streams on that signal. That can race the native abort transaction
and idle event. Keep the server and event subscription alive through the one
native abort response, explicit terminal and required subsequent idle; only then
perform independent bounded cleanup. A supervisor may terminate an uncertain
attempt, but cannot turn termination into idle evidence. Preserve separate
server-dispose, event-reader cancellation, host-close and sandbox-destroy cleanup
attempts; parent independently verifies container removal. This observer owns none
of those resources, and its `close()` must not be mistaken for remote cleanup.

Minimal upstream work now also includes a public per-client SSE fetch seam and
explicit no-reconnect/error propagation, alongside the single adapter-owned
abort/idle callback and separate lifetime signal described above. No package edits
or live probe were added here. Actual native active-turn interruption, terminal
ordering, same-session continuation, fresh typed receipt/native result correlation
and final successful terminal remain unqualified by these synthetic SDK tests.
The configured TanStack adapter and all completed-turn/Claude probes are unchanged.

## Offline validation

Installed binaries, separate commands from experiment directory:

```sh
./node_modules/.bin/tsc --noEmit
./node_modules/.bin/tsx --test src/agent-transport/diagnostics.test.ts src/agent-transport/qualification*.test.ts
./node_modules/.bin/tsx --test src/agent-transport/*.test.ts
# Repository root:
pnpm run lint:unstaged
```

Tests exercise actual MCP dispatch, payload/schema/host binding, final-text
non-submission, session lifecycle, secret-reference config, advertised schema
non-disclosure, immutable private file persistence, independent cleanup failures,
key/routing behavior and installed Docker argv-vs-Env boundaries. No test establishes
live endpoint compatibility, skill loading, actual OpenCode resume or live active-turn
ordering (simulated Harness continuation is covered). Root padding lint is narrow and can report zero active rules; it is not
general correctness lint. No dependency/lock changes. Parent owns live admission,
review, cleanup verification and integration.
