# Parent-only native Bash synthetic canary (trace-m2a)

This is a **separate prepared preflight**, not a successful native qualification.
Workers must not run this entry point, Docker, or standalone Claude. The real
credential gate in `claude-qualification.ts` stays closed and has no override.
This probe never reads an auth variable and never accepts an auth argument.

## Endpoint investigation and remaining support gap

Installed first-party `@anthropic-ai/claude-agent-sdk` 0.2.44 `cli.js` reads
`ANTHROPIC_BASE_URL` as the Anthropic client base URL and recognizes nonstandard
base hosts. `sdk.d.ts` exposes `Options.env` and the public `query` interface.
The installed README/types do **not** document a custom-provider wire contract
or guarantee standalone **2.1.237** OAuth behavior with a loopback HTTP endpoint.
No external documentation was fetched. This is source-backed endpoint-route
scaffolding, not a claim that arbitrary stub providers are officially supported.
Parent must confirm the version's first-party custom endpoint documentation and
run this probe before interpreting the route as working. If the CLI rejects HTTP,
authenticates elsewhere, changes its request format, performs extra API calls,
or never invokes Bash, the result is failure—not evidence of filtering. Do not
replace that failure with a shell-only receipt or a different provider.

## Fixed protocol and evidence

`native-bash-preflight.ts` uses public SDK `query` and the existing
`isolatedSdkRuntime`; no custom coding tool, MCP server or model provider library.
It binds an ephemeral HTTP listener to **127.0.0.1 only**, and supplies only that
URL through `ANTHROPIC_BASE_URL`. The deterministic stub supports exactly one
initial `/v1/messages` POST and one tool-result POST, in JSON or Messages SSE.
Unexpected requests, malformed replies, retries and duplicate results fail closed.
Bodies and headers are transient in memory and never logged or persisted. A
bounded request body is discarded on error. There are no external HTTP clients.

The stub emits one Bash tool request containing a fixed command using the
runner's absolute `process.execPath` Node executable (validated simple path).
Only its generated nonce and private receipt path vary. The permission callback
admits that exact command once in the expected protocol phase; other tools,
commands and additional input keys are rejected. The command checks only whether
`CLAUDE_CODE_OAUTH_TOKEN` is an own environment property; it never reads or prints
the value. It writes an exclusive mode-0600 nonce/boolean receipt outside any
repository and returns the same nonce/boolean in captured tool stdout. Both the
returned tool result and independently read file must match the fresh nonce and
each other. Missing callback admission, missing receipt, stale nonce, wrong phase,
CLI failure or missing terminal success fails the probe. This is stronger than
trusting a final model statement, but is not adversarial process attestation.

Only the final fixed-vocabulary/boolean receipt reaches public stdout:

- `nativeBashRan`: true only after the complete evidence chain succeeds;
- `syntheticOAuthPresent`: true if the synthetic OAuth variable reached Bash;
- `realCredentialQualified`: always false.

Both success and failure now include a `diagnostics` object. Failure also emits
`probeFailed: true` and `realCredentialQualified: false` and exits nonzero.
No HTTP bodies/headers, auth, shell output, CLI version output,
session IDs, model logs or error objects are emitted. The CLI's stderr is ignored;
its stdout is consumed privately by the SDK. Session persistence is disabled and
all private files are removed after completion (container removal is the backstop).

## Safe diagnostic interpretation (next-m2a)

Parent's prior network-none container attempt returned only a generic failure;
its cause remains unknown. The new diagnostic receipt exposes only a fixed stage
and monotonic booleans, never error messages, paths, request URLs, IDs or outputs.
The first explicitly detected failure is latched so later cleanup cannot replace
it. Any latched failure irreversibly prohibits a successful final receipt and
forces the entrypoint's nonzero exit status, even if later evidence is valid.
Exactly one successful terminal result is required: missing, unsuccessful,
duplicate or contradictory terminal outcomes fail closed. If an operation throws, its current fixed stage is latched. Stages are:
`guard`, `temporary-state`, `version`, `listener`, `sdk-start`, `request-class`,
`request-body`, `protocol`, `permission-dispatch`, `tool-response`, `native-result`,
`filesystem-match`, `cleanup`, `complete`. They describe detection, not a proven
root cause. For example, an SDK exception while awaiting an HTTP exchange may
point to the last protocol stage rather than the underlying CLI error.

Booleans identify progress without retaining payloads:

- `versionMatched`, `listenerReady`: private version check and loopback setup;
- `requestSeen`, `requestClassAccepted`: any request versus admitted POST route;
- `streamingRequested`, `jsonRequested`: parsed request transport class;
- `permissionDispatched`, `permissionAdmitted`: callback reached and exact command
  admitted once; these are not interchangeable;
- `toolResponseAccepted`: nonce-correlated successful tool result parsed;
- `nativeInitSeen`, `nativeResultSeen`, `nativeResultSuccess`: SDK progress;
- `filesystemMatched`: independently read receipt matched the tool result.

There is no stderr-observed flag. The custom isolated spawn discards native
stderr, bypassing the SDK local-spawn stderr listener. Silence in the public
receipt therefore says nothing about whether native stderr was produced.

Installed SDK 0.2.44 source confirms `canUseTool` adds
`--permission-prompt-tool stdio`, and only native `can_use_tool` control requests
invoke the callback. A native tool returning without that dispatch must still
fail admission; we do not auto-allow Bash or infer callback success from output.
SDK launch selects native versus JS execution using filename-extension checks,
not binary-format verification, then calls the custom spawn hook.
`isolatedSdkRuntime` requires the explicit CLI as the launch command. An artifact
classified as JavaScript by its filename can therefore fail at `sdk-start`;
a native-looking filename is not proof of a compatible executable format.
No fallback was introduced.
The SDK also mutates its own env input; the existing isolated snapshot remains
in use. Request-route differences (including token-count or non-Messages calls),
SSE/JSON framing differences, and CLI auth/onboarding behavior remain possible
compatibility failures. The stub still rejects extra routes rather than widening
its authority. Do not infer which occurred from the old generic receipt.

Offline regressions exercise a rejected permission callback followed by admitted
exact-command execution through a real ordinary shell, valid nonce/file evidence
and a successful terminal; the final receipt remains failed. Missing, duplicate
and contradictory terminal sequences are separately rejected. Additional tests
exercise first-error latching through a malformed real protocol call and later
failure/cleanup; a sanitized subprocess invokes the actual
entry point without opt-in and verifies a guard-only receipt, nonzero exit and
empty stderr without reaching the CLI. Existing real-shell command/nonce tests
remain intact. These are not a replay of the parent's native failure.

## Exact parent-only build/run requirements

Use the clean-context and digest-pinned base-image hygiene described in README.
Base image must already contain the current experiment at `/opt/product`, its
lockfile-matching installed Linux deps (SDK 0.2.44, tsx 4.21.0), Node >=22.19 at a canonical absolute simple path (letters, digits, `_./-`), `/bin/sh`, git at `/usr/bin/git`, rg, pnpm 12.18.0 and standalone
Claude **2.1.237** at **`/opt/claude/claude`**, all executable by UID/GID 1000.
The preflight captures `--version` privately and rejects other CLI versions.
Tool PATH is constructed explicitly; no shell profile or user home is mounted.
All files in the image, especially the root user's home and CLI config locations,
must be free of credentials and pre-existing sessions. An env allowlist cannot
sanitize secrets baked into an image. Parent records base/CLI hashes and tool
versions privately, without dumping environment/configuration.

From a clean experiment context, parent only (substitute the actual digest):

```sh
docker build --network=none \
  --build-arg BASE=task-workspace-offline@sha256:ACTUAL_DIGEST \
  -f src/task-workspace/NativeCanary.Dockerfile -t task-workspace-native-canary .
docker run --rm --init --network=none --read-only --cap-drop=ALL \
  --security-opt=no-new-privileges --pids-limit=128 --memory=1g --cpus=1 \
  --tmpfs /tmp:rw,nosuid,nodev,mode=0700,uid=1000,gid=1000 \
  -e TASK_WORKSPACE_NATIVE_CANARY=disposable-network-none \
  task-workspace-native-canary
```

**No auth `-e`, env-file, host mounts, home mounts, Docker socket or host network.**
Docker's network-none namespace permits loopback, not external networking. The
runner cannot prove namespace/mount/image isolation internally; opt-in and
`/.dockerenv` are acknowledgments, not attestations. Parent must verify launch
configuration. Private writable `/tmp` is required for tsx IPC, CLI state, cwd and
receipt. CLI HOME, config and cwd are new private directories there. The child
gets a constructed environment with only toolchain/runtime controls, a generated
`synthetic-only-<uuid>` OAuth value, local endpoint and nonessential-traffic flag;
it never inherits `process.env`. Network isolation—not that flag—blocks external
attempts. Parent may supervise/terminate a hung container; no product timeout is
introduced. Do not remove network isolation to make a failing probe succeed.

## Offline tests and limits

Workers run only ordinary shell synthetic tests, never SDK `query`, the native
CLI, Docker, HTTP listeners or real auth. Tests execute the actual fixed command
with absent/present synthetic env and compare its file and stdout receipts; test
wrong phase, arbitrary commands, missing admission, stale/malformed/replayed
results; and parse SSE framing. These prove command/protocol mechanics only.
They do not demonstrate native Bash, actual endpoint compatibility, Docker
isolation or the CLI permission callback behavior. A successful parent synthetic
run still does not qualify real-token storage, alternative auth mechanisms,
resume paths, hostile source files, transient edits or other native tools. A true
`syntheticOAuthPresent` is a containment failure observation; false is one narrow
synthetic observation, not authority to open the real-credential gate.
