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

## Offline validation

Installed binaries, separate commands from experiment directory:

```sh
./node_modules/.bin/tsc --noEmit
./node_modules/.bin/tsx --test src/agent-transport/qualification*.test.ts
./node_modules/.bin/tsx --test src/agent-transport/*.test.ts
# Repository root:
pnpm run lint:unstaged
```

Tests exercise actual MCP dispatch, payload/schema/host binding, final-text
non-submission, session lifecycle, secret-reference config, advertised schema
non-disclosure, immutable private file persistence, independent cleanup failures,
key/routing behavior and installed Docker argv-vs-Env boundaries. No test establishes
live endpoint compatibility, skill loading, Harness/OpenCode resume or active-turn
ordering. Root padding lint is narrow and can report zero active rules; it is not
general correctness lint. No dependency/lock changes. Parent owns live admission,
review, cleanup verification and integration.
