# M1a task-0r5z.2.1 — bounded transport probe

Separate from `develop.example.ts`, workflow integration and storage. No OpenCode
substitution. PostgreSQL/PGlite remains the reference; no R2 changes.

## Run offline (default; no agent process, config or credential lookup)

From `experiments/remote-composition-protocol`:

```sh
./node_modules/.bin/tsx src/agent-transport/cli.ts
./node_modules/.bin/tsx --test src/agent-transport/*.test.ts
./node_modules/.bin/tsc --noEmit
# From repository root:
pnpm run lint:unstaged
```

The report is **installed-source evidence**, not runtime capability negotiation.
Tests use in-memory JSON-RPC fixtures with the real installed TanStack ACP client;
they do not qualify Claude or Pi live. No agents were started for implementation.

## Exact installed versions and public seams

| Component | Version | Evidence location under node_modules |
| --- | --- | --- |
| TanStack AI / harness / sandbox | 1.16.0 / 0.10.0 / 1.7.4 | corresponding package.json |
| TanStack ACP | 1.2.3 | `@tanstack/ai-acp/src/index.ts`, `session/acp-client.ts`, `adapters/compatible.ts` |
| Claude Code ACP | 0.16.2 (npm marks deprecated) | `@zed-industries/claude-code-acp/dist/acp-agent.js` |
| Claude Agent SDK (Code engine bundled by adapter) | 0.2.44 | experiment lockfile; adapter package.json |
| Pi ACP | 0.0.36 | `pi-acp/README.md`, `dist/index.js` |
| Pi coding agent | 1.5.2 | experiment direct pin, package.json and bundled CLI |
| ACP SDKs (TanStack / Claude / Pi adapter) | 1.8.0 / 0.14.1 / 0.26.0 | experiment lockfile |

Pins identify installed code, **not** a live agent-reported engine version.
No standalone Claude CLI binary is substituted: this adapter uses the official
Claude Agent SDK and its bundled Code engine. Different SDK versions require
actual interoperability qualification, not inference from package version numbers.
Dependencies were added with machine pnpm 12.18.0, exact pins, `--ignore-scripts`,
and the existing machine store. No approvals or project policy changes. Adding Pi
also changes pnpm's resolved optional-peer snapshots for some existing packages
(e.g. jiti/OpenAI optional peers); their direct version pins are unchanged.

`acpCompatible({ openTransport })` is the public TanStack text-adapter escape hatch;
it accepts `AcpSessionTransport` (stdio `SpawnHandle` or parsed JSON-RPC streams).
`startAcpSession` is the narrower exported client used here. Its returned handle is
only `sessionId`, `resumed`, `prompt`, `cancel`, `dispose`. No private deep imports.
This slice does not wire a chat adapter or change parent integration.

## Capability findings (source inspection only)

* **Native tools:** `tool_call` / `tool_call_update` are execution observations,
  not a complete catalog. Standard ACP/TanStack handle has no native `tools/list`
  or `tools/call`. Available slash commands are not tools. Claude adapter enables
  the SDK `claude_code` tool preset internally; that is not an exposed invocation
  API. Native Pi SDK `AgentSession.getAllTools()` lists names/descriptions/schema
  (`dist/core/agent-session.d.ts`); native RPC offers `bash`, not a general named
  native-tool invocation/catalog protocol. Tools run by the model remain native
  agent executions. Host MCP bridging is a separate surface, not a replacement
  native catalog. Pi ACP explicitly does not wire supplied MCP servers to Pi.
* **Mid-turn steering:** Pi native RPC has `steer` and `follow_up`; steering is
  delivered after current tool calls, before the next LLM call, not an immediate
  tool interruption. Pi ACP advertises `_meta.steering.supported` and implements
  pre-standard `_session/steering` with idle behavior `promptRequired`. TanStack's
  session handle does not expose extension requests or this initialize metadata;
  its extension hook is notification-only. Claude ACP 0.16.2 has no corresponding
  steering method. No speculative prompt-as-steering fallback is implemented.
* **Queue:** Pi ACP `PiSession` queues concurrent prompts locally; its `/queue`,
  `/steering`, `/follow-up` commands configure delivery. Native Pi supports explicit
  `streamingBehavior` and queue clearing. Claude ACP `prompt()` pushes into the SDK
  input and reads a shared query iterator: concurrent calls cannot be claimed as a
  qualified ordered queue. This probe rejects concurrent prompts rather than
  inventing semantics or silently serializing user intent.
* **Interrupt:** TanStack sends ACP `session/cancel` (notification). Claude calls
  `query.interrupt()`; Pi adapter resolves queued prompts as cancelled, clears Pi
  queue and aborts. Native Pi `abort` alone may continue queued messages; native
  callers need `clear_queue` before abort. Notification delivery is not proof of
  remote quiescence; live proof must inspect turn terminal outcome and descendants.
* **Handshake gap:** TanStack consumes initialize and does not return capabilities,
  auth methods or agentInfo. It rejects a higher protocol version, but accepts older
  ones; its clientInfo version is hardcoded `0.1.0`, not package version `1.2.3`.
  Tests pin this actual wire behavior. The probe does not invent a negotiated report.

## Bounds and security limitations

The library has 30s operation deadlines, 2s cleanup deadline, 4096-character prompts,
256 session-wide update budget, no transcript retention and cancelled permission
requests. Overflow during initialization, active prompts **or idle** latches failure,
starts bounded idempotent teardown immediately, and rejects subsequent operations.
Late updates after closure are ignored. Cleanup failure is not retried or treated as
proof of quiescence. Stdin stream errors (including EPIPE) have a permanent listener,
reject writes with redacted errors and share idempotent process-group cleanup. CLI
launch is explicit `--live`, Linux only, with an explicit owned cwd. CLI kills the
owned process group on completion/failure/signals. stderr is consumed by TanStack's
4096-character tail but not printed; public exceptions are redacted. Tests cannot
prove upstream tools obey permission denial. Agents run local tools themselves:
**this is not a sandbox**, and cancelling client permissions does not disable their
own filesystem/shell access. Use an owned disposable container for live work.
Upstream ACP parsers can buffer large frames before callbacks: update count is not
a byte/memory bound. Process-group cleanup cannot contain a daemon that escapes the
group; remote cancellation cannot be proved by a local timer. Hard runner loss or
SIGKILL cannot guarantee cleanup. No production/durability qualification is claimed.
The live smoke records only stopReason/counters, not response text: `end_turn`
proves a completed protocol exchange, not semantic compliance with `PROBE_OK`.

## Parent-only live smoke commands — NOT RUN

Run only after parent admission in a Linux disposable environment with no mounted
repository credentials. Commands below create fresh HOME/cwd under an explicitly
parent-owned temporary directory. The only authentication source for Claude is the
direct `CLAUDE_CODE_OAUTH_TOKEN`; no API-key substitution/login/token refresh helper.
Supply token through the trusted parent environment, never command-line literal,
trace output or checked-in file. Disable shell tracing. This is **smoke only**;
native catalog/invocation, mid-turn steering, queue order and interrupt quiescence
remain separate qualification gaps, not claimed results of these commands.

```sh
cd /absolute/path/to/experiments/remote-composition-protocol
set +x
: "${CLAUDE_CODE_OAUTH_TOKEN:?parent must supply directly}"
PROBE_ROOT=$(mktemp -d)
mkdir -p "$PROBE_ROOT/home" "$PROBE_ROOT/work" "$PROBE_ROOT/claude"
# Shell builtins/assignment prefixes: secret bytes never become executable argv.
export CLAUDE_CODE_OAUTH_TOKEN
HOME="$PROBE_ROOT/home" CLAUDE_CONFIG_DIR="$PROBE_ROOT/claude" \
  AGENT_PROBE_CWD="$PROBE_ROOT/work" \
  ./node_modules/.bin/tsx src/agent-transport/cli.ts --live claude
```

Pi does **not** automatically treat `INFERENCE_BASE_URL` as a provider setting.
The parent must configure `models.json`. This command explicitly maps the supplied
base URL to the OpenAI provider, uses the parent's GPT model ID and explicit endpoint
key (set a deliberate non-secret placeholder only for a parent-confirmed unauthenticated endpoint), and selects it in isolated settings. The base URL must include the API prefix
expected by the endpoint (e.g. `/v1`). This example uses OpenAI Responses; if the
parent endpoint only supports Completions it must choose/configure that API before
qualification, not silently fall back. No endpoint compatibility is asserted.

```sh
cd /absolute/path/to/experiments/remote-composition-protocol
set +x
: "${INFERENCE_BASE_URL:?parent endpoint required}"
: "${GPT_MODEL:?parent GPT model ID required}"
: "${INFERENCE_API_KEY:?explicit endpoint key or deliberate unauthenticated placeholder required}"
export INFERENCE_BASE_URL INFERENCE_API_KEY GPT_MODEL
PROBE_ROOT=$(mktemp -d)
mkdir -p "$PROBE_ROOT/home" "$PROBE_ROOT/work" "$PROBE_ROOT/pi"
export PI_CODING_AGENT_DIR="$PROBE_ROOT/pi"
# Writes only URL/model and an environment-reference key, never key bytes.
INFERENCE_BASE_URL="$INFERENCE_BASE_URL" GPT_MODEL="$GPT_MODEL" node --input-type=module -e '
import { writeFileSync } from "node:fs";
const dir = process.env.PI_CODING_AGENT_DIR;
writeFileSync(`${dir}/models.json`, JSON.stringify({providers:{openai:{
  baseUrl:process.env.INFERENCE_BASE_URL, api:"openai-responses",
  apiKey:"$INFERENCE_API_KEY", models:[{id:process.env.GPT_MODEL}]
}}}), {mode:0o600});
writeFileSync(`${dir}/settings.json`, JSON.stringify({
  defaultProvider:"openai",defaultModel:process.env.GPT_MODEL
}), {mode:0o600});
'
# No env KEY=secret executable: inherited exported values stay in environment.
PATH="$PWD/node_modules/.bin:$PATH" HOME="$PROBE_ROOT/home" \
  PI_ACP_PI_COMMAND="$PWD/node_modules/.bin/pi" \
  AGENT_PROBE_CWD="$PROBE_ROOT/work" \
  ./node_modules/.bin/tsx src/agent-transport/cli.ts --live pi
```

`process.ts:agentEnvironment` builds child environments from required per-agent
allowlists, never spreads the parent environment. Both require PATH and absolute
HOME. Claude additionally requires absolute CLAUDE_CONFIG_DIR and direct
CLAUDE_CODE_OAUTH_TOKEN. Pi requires absolute PI_CODING_AGENT_DIR and
PI_ACP_PI_COMMAND plus INFERENCE_BASE_URL, INFERENCE_API_KEY and GPT_MODEL; it forces
PI_SKIP_VERSION_CHECK=1. Unrelated credentials, NODE_OPTIONS, preload paths, proxy
settings and provider fallbacks are not forwarded. Missing/blank required values
fail before spawn; Pi rejects URLs with embedded userinfo. Parent must ensure the
isolated Pi files actually select the intended provider/model (not auto-discovered
ambient config). Secrets remain sensitive process-environment data even though they
are absent from executable argv. Do not enable shell tracing or dump environments.

Offline tests include real stdio subprocess fixtures (never live agents): an active
prompt waits for cancellation before returning `cancelled`, and a fixture closes fd 0
while remaining alive to exercise a real broken pipe. In-memory fixtures exercise
update overflow during session initialization, prompt processing and idle periods,
plus deadlines, redaction, concurrency and teardown idempotence. Environment tests
use fabricated strings only, including cross-agent secrets and NODE_OPTIONS.
These are implementer-run boundary tests, not independent review or live proof.

Keep the owned temporary directories private for parent inspection/cleanup. Do not
publish raw session/config files. Do not run `develop.example.ts`. Parent owns
integration, future live authority, endpoint selection and evidence assessment.
