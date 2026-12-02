# Bounded workflow operations v1 (lane B)

This is a separate, repository-local API entry point. The original `workflow.ts`
CLI remains unchanged. CLI and MCP import **the same** parser and dispatcher in
`.github/qrspi-hosted/workflow-operation.ts`. There is no new scheduler, backend
selector, methodology policy or run/idempotency store. The parser reuses the
existing strict v1 `Request`; execution imports `prepare`/`executePrepared` and
persistence uses `Runs` and its `Record` unchanged. Native YAML continues to own
execution, loops, fan-out and models; workflow-local helpers own acceptance.
`methodologyAcceptance` is always `null`, never inferred from completion.

## Setup and checks

Use the existing CI/native toolchain and locks (no package-manager migration):
Node 22.23.4, npm/package-lock, uv 0.13.7, Python 3.12.16, frozen
`.github/qrspi-spec-kit/uv.lock` (Spec Kit
`980b3d027f4bd7958c35f97f618d854b41320e3f`) and Pi 1.5.2.

```sh
npm ci --prefix .github/qrspi-hosted --ignore-scripts --no-audit --no-fund
uv sync --project .github/qrspi-spec-kit --frozen --python 3.12.16 --no-dev
npm run check --prefix .github/qrspi-hosted
npm test --prefix .github/qrspi-hosted
```

The last command runs **all** hosted tests at normal/default concurrency, including
operation tests; do not replace it with a serial or isolated substitute. For the
production review protocol checks, provision the exact external source pinned by
`.github/workflows/qrspi-runtime-ci.yml` into private HOME, not this worktree:

```sh
review="$HOME/workflow-operations-review-cli"
mkdir -p "$review"
git -C "$review" init -q
git -C "$review" fetch https://github.com/mickmister/github-ultimate.git a8c1fd67981ab662ac4d4c2872e4ee89e3315a03
git -C "$review" archive FETCH_HEAD | tar -x -C "$review"
(cd "$review" && "$OLDPWD/.github/qrspi-hosted/node_modules/.bin/pnpm" install --frozen-lockfile --ignore-scripts)
GITHUB_ULTIMATE_ROOT="$review" QRSPI_INTEGRATION=1 npm test --prefix .github/qrspi-hosted
```

Run this from the repository root with a fresh disposable review directory.
The pnpm executable is the existing locked hosted dependency, not a package
manager migration. Without `GITHUB_ULTIMATE_ROOT`, external protocol tests skip.
Two optional Nix integration tests require `NIX_INTEGRATION=true`; default runs
skip them. Existing Git-owned Nix flakes/locks were inspected; they serve fixture
and cache proofs, not this native application setup. No tools were missing and
no setup declarations were changed in this recovery.

### Recovery and verification scope

The six lane-B feature files were recovered from immutable, unapproved source
`67845af000a0389c4a3606d63b43938b7ef434ff` onto destination base
`00496e30e13fb2e93eead5548c80459486649ae2`; no historical branch was rewritten.
The retained two-file repair yields Git blobs
`21caf80b18ce7376c3f8d1d85045aa9cafbc7930` (CLI) and
`9964ef56407b3cf27509ce899fae881d0896b903` (tests).
CLI stdin now uses incremental UTF-8 decoding, like MCP, retaining the 128000-byte
bound. The real-process regression acknowledges raw child-side chunks before
each write, splitting 2/3/4-byte characters at every continuation byte. It checks
operation/request identity, stored inputs, durable retry identity and MCP parity,
plus multibyte oversized-input rejection.

At this base, `npm run check`, all eight operation tests, and the full
normal-concurrency `npm test` with the pinned review source above passed:
221 tests, 219 passed, two optional Nix tests skipped, zero failed. This is local
implementer evidence, not fresh-runner qualification or independent approval.
No lane-A or common contract/lifecycle source was changed. The local adapter
continues to call current `prepare`/`executePrepared`, including current native
graph authorization; it does not restore old execution mechanics.

## Envelopes and identities

Every envelope has **exactly** `schemaVersion:1`, nonempty string `operationId`,
`operation`, and the operation-specific fields below. Unknown/missing fields and
wrong types reject, including nested Request identity fields. Text is bounded by
the shared contract. Wire inputs are JSON. Transport frames are at most 128000
bytes. JSON object duplicate-key detection is not provided (JSON.parse semantics).

| operation | additional required fields | meaning |
| --- | --- | --- |
| `list` | none | configured **operation** capabilities, not a workflow catalog |
| `describe` | `name` (one of these operation names) | bounded support/details |
| `validate` | `request` (existing exact v1 Request) | read-only pinned graph/resource and operator authority checks |
| `run` | `runtime`, `request` | explicit pinned launch through existing Runs |
| `task` | `task` (nonempty string) | always explicit `UNSUPPORTED`; no chooser inserted |
| `status` | `runId` | provider observation/reconciliation, never launch |
| `inspect` | `runId` | private durable record read, no provider calls |
| `cancel` | `runId` | explicit provider cancellation request where supported |
| `wait` | `runId`, `timeoutSeconds` (finite 0–86400) | observation-only deadline |

`operationId` is correlation, **not** a second idempotency key. Only Request's
`requestId` and the common Runs digest define launch identity. Same-request
retries reuse the durable record, changed request/runtime conflicts, and uncertain
launches never automatically replay. A caller must preserve its original request
ID after transport loss. Do not create a new request ID to “recover” an uncertain
effect. Inspect and reconcile read-only instead.

Results have exactly `schemaVersion:1`, `operationId`, `operation`,
`methodologyAcceptance:null`, `ok`, and either `value` or
`error:{code,message}`. Invalid envelopes return null correlation/operation
rather than reflect unvalidated identity. Codes: `INVALID`, `UNSUPPORTED`,
`NOT_FOUND`, `CONFLICT`, `FAILED`. Arbitrary provider/subprocess error messages
are not returned. Failures after dispatch do not authorize a retry with new
identity. Inspect private evidence. Successful inspect/status/run values include
the original durable run handle and recorded provider handle, not a replacement
transport ID. Wait returns the existing `{schemaVersion:1,outcome,record}` value.
A timeout is successful observation termination, not execution failure/cancel.
Cancellation request and terminal canceled state are distinct.

## CLI

Provide one JSON envelope on stdin. Only trusted operator flags are accepted:
`--state-dir ABSOLUTE [--config TRUSTED_FILE]`. The JSON result is stdout; invalid
operations exit 1. A successful operation envelope (including a run with failed
engine state or wait timeout) exits 0; inspect the returned state/outcome.

```sh
printf '%s\n' '{"schemaVersion":1,"operationId":"discover-1","operation":"list"}' |
  node --experimental-strip-types .github/qrspi-hosted/workflow-operation-cli.ts \
    --state-dir "$HOME/private-workflow-runs"
```

Without config, only list/describe/inspect are supported. With config, runtime
`local` provides validate/run/status/wait. Config has the existing trusted Binding:
`{repository,checkout,workspace:{handle,ref},capabilities,native?}`; checkout must
be absolute. `native` retains the existing Pi native operator ceiling semantics.
Do not accept config, checkout or state paths from untrusted operation inputs.
Private run records/evidence must never be exposed as public artifacts/Documents.

To run, send `{"schemaVersion":1,"operationId":"launch-1","operation":"run",
"runtime":"local","request":...}` with the existing v1 pinned Request and the
trusted config flag. The request includes exact workflow repository/commit/path,
workspace handle/ref, sources, inputs and explicit capability/timeout policy.
No timeout/model/policy defaults are synthesized by this adapter.

Local `run` is **foreground synchronous**: it executes the native engine, persists
`result.json`, and returns the common `queued` launch record. Follow with `status`
or `wait` to reconcile the saved result to the native terminal state/evidence.
No background runner is promised. A lost launcher with no saved result is
`uncertain`; absence is not failure or permission to launch again. SIGINT/SIGTERM
of the foreground adapter abort its owned execution using existing engine cleanup,
not an observation deadline. Hard process/runner loss can leave uncertain effects.
Local API `cancel` is unsupported (advertised false), even though the common
provider interface can support cancellation. It does not mutate cancellation
intent for unsupported local cancellation. `wait` never calls cancel or launch.

## MCP

```sh
node --experimental-strip-types .github/qrspi-hosted/workflow-mcp.ts \
  --state-dir "$HOME/private-workflow-runs" --config "$HOME/workflow-config.json"
```

This is a usable bounded **stdio** server: newline-delimited JSON-RPC 2.0,
protocol `2024-11-05`, `initialize`, `ping`, `tools/list`, and `tools/call`.
Initialize with that version (others reject). `tools/list` exposes one tool,
`workflow_operation`, with strict discriminated operation-envelope JSON Schema.
`tools/call` takes `{name:"workflow_operation",arguments:ENVELOPE}` and returns
the **identical** CLI operation result JSON as one text content block; `isError`
is the inverse of `ok`. Tool schema's nested Request is checked by the shared
strict runtime parser; it is not a second Request definition. JSON-RPC errors
remain protocol errors, distinct from operation-result errors.

There are no MCP resources/prompts, HTTP/auth broker, resumable sessions,
background launches or cancellation-to-provider mapping. Notifications have no
operation effects. In particular `notifications/cancelled` does **not** request
run cancellation. Send the explicit `cancel` operation for providers that
advertise support. The stdio server processes frames serially; it cannot service
another call while a foreground run is executing. Use another process for
observation. No external MCP SDK/client interoperability qualification is claimed;
process-level framing/negotiation and dispatcher parity are tested here.

## Authority, proof and deferred work

Only a trusted host can inject a Provider/validation authority via the TypeScript
Host interface. Request `runtime` cannot select an arbitrary provider; mismatch
returns unsupported with no fallback. Subsequent mutations/observations enforce
the record's runtime via Runs. Inspect is a private operator read API. Isolate the
state directory/config to the authorized operator/workspace; these entry points
are not a multi-tenant network security boundary.

Discovery depends on configured host authority, not optimistic future support.
The local provider hides pi-native from discovery without a native ceiling;
per-graph `prepare` remains the actual authorization check. `list` does not scan
repository branches or invent an allowlist of graph/role IDs. A workflow catalog
and richer describe-workflow metadata are deferred.

Tests cover strict parsing/identity, cross-adapter discovery and lifecycle parity,
real CLI/MCP processes, preserved provider handles, conflicts/uncertain launch
without replay, cancellation intent versus completion, timeout observation,
error redaction, authorization failure before intent, and actual pinned Spec Kit
execution from a dirty checkout using exact Git resources. The full suite also
exercises real Pi with **synthetic inference**; that is not live-provider or
production deployment evidence. Existing Runs tests cover stalled observations
and discarded late updates. No live credentials are required by these tests.

Task-directed chooser, Docker, generic Actions, browser migration, remote auth,
additional source members and nixRecipeId resolution remain unsupported. Browser
migration belongs to follow-up in github-ultimate. Devframe is **not adopted or
qualified**; no pinned Devframe spike was run, and none is required for this plain
contract. Any future evaluation must be a separately bounded pinned spike without
package-manager migration. This source/check evidence does not claim independent
reviewer approval, candidate publication, final integration or auto-delivery;
those remain the supervising host's exact-SHA responsibilities.
