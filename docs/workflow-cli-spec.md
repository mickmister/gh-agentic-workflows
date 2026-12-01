# Portable workflow CLI

Owner: task-16a.9. Status: implementation specification, not a claim that these
commands already exist. Reader: the CI implementer, three reviewers and tester.

## Goal

Run an authorized Spec Kit workflow locally in Docker or remotely in GitHub Actions
through one TypeScript API and CLI. Reuse the pinned Spec Kit/Pi engine, capability
adapters, private evidence and Nix preparation. Adding a supported graph should
normally require YAML and prompts, with no copied launcher or provider workflow.

## Assumptions

The provisional executable name is `workflow`. Initial containers target Linux
amd64. Existing workspace/GitHub credentials and configured policy supply authority;
the CLI does not invent a new approval process. Source/configuration is Git-owned.
The first delivery can use a repository-local Node entry before npm distribution.
These defaults can be revised without changing durable run identities.

Devframe is a candidate for typed RPC/CLI/MCP exposure. A bounded pinned-version
spike may demonstrate reuse, but it must not delay the first real Actions execution.
Core request and run records stay JSON-serializable and independent of a live RPC
connection. Existing host authorization and strict schema validation remain required.

## Requirements

### Commands and observable behavior

```sh
# Exact workflow selection by the caller; CI does not insert a chooser.
workflow run --request ./review-request.json --runtime docker
workflow run --request ./review-request.json --runtime github-actions

# A task starts a designated orchestration agent that selects the graph/inputs.
workflow task --request ./task-request.json --runtime github-actions

workflow validate --request ./review-request.json
workflow status RUN_ID --json
workflow inspect RUN_ID --json
workflow cancel RUN_ID --json
workflow wait RUN_ID --timeout 1800 --json
```

`run` and `task` return a durable handle promptly after recording launch intent.
They do not keep an RPC request open for the workflow's lifetime. Optional `--wait`
on launch uses the same wait implementation. `validate` checks structure and exact
references without dispatching models, building tools or writing source. Help must
identify required configuration, defaults, examples and implemented limitations.

`--json` writes one versioned JSON result to stdout; human progress/diagnostics use
stderr. Exit 0 means the requested operation succeeded, not that an asynchronous
workflow was approved. Invalid input is nonzero. Waiting returns success only for
successful workflow completion; rejection/failure/cancellation and a wait timeout
are distinct machine-readable outcomes. A wait timeout leaves the remote run alive.
Cancel records cancellation requested; it reports canceled only after provider and
owned-process cleanup settle. Repeated status/inspect/wait must not replay work.

### Common request

Use one strict versioned JSON request for both transports. Reject unknown fields
and unsupported capabilities before effects. The following shows the data shape;
the implementer must replace placeholders with validated real identities in examples.

```json
{
  "schemaVersion": 1,
  "requestId": "caller-stable-idempotency-key",
  "mode": "workflow",
  "workflow": {
    "repository": "mickmister/gh-agentic-workflows",
    "commit": "FULL_40_HEX_COMMIT",
    "path": ".github/agent-workflows/review.yml"
  },
  "inputs": {},
  "workspace": { "handle": "BOUND_WORKSPACE", "ref": "BOUND_STABLE_REFERENCE" },
  "sources": [
    { "repository": "OWNER/REPO", "commit": "FULL_40_HEX_COMMIT", "member": "app" }
  ],
  "policy": { "capabilities": ["source-read", "execute-tests"], "timeoutSeconds": 1800 },
  "nixRecipeId": "OPTIONAL_EXACT_RECIPE_IDENTIFIER"
}
```

Task mode replaces `workflow` with task instructions/context; the selected graph,
its exact revision and inputs must be recorded before execution. Selection belongs
to the designated agent, not keyword routing in the host. Invalid explicit workflow
input never silently becomes task mode. Only designated orchestrators may delegate.

The runtime is a transport option and is recorded in the launch identity. Reusing a
request ID with different effective inputs, source pins, runtime or policy is a
conflict. A repeated identical request returns the existing run handle. If dispatch
times out after a possible provider effect, return `uncertain` and reconcile by
stable provider correlation before any new dispatch. Never use a blind retry to
resolve an uncertain effect. Branches may be resolved once at the client boundary;
the delivered execution request and evidence carry exact immutable revisions.

### Nix and configuration

`nixRecipeId` is optional; a CLI convenience flag may be `--nix-recipe ID`. Explicit
flag/file conflicts fail rather than silently overriding input. Resolve a supplied
identifier to exact pinned source/input/output/system information and authorization.
A verified cache miss may build the same recipe. Unknown ID, platform mismatch,
access, transport and signature/content failures remain distinct from a miss.

Omission permits agent discovery, creation and modification of Git-owned Nix
configuration under policy. Mid-workflow pinned provisioning remains possible.
Useful dependencies are recorded in Git files/locks, not inferred from every local
install. Changed relevant inputs get a new actual recipe identity. Record requested
and actual IDs separately. Include selected dirty/untracked/imported files, modes,
locks, output/system and evaluator/impure-input settings in the prepared identity;
bind the used snapshot to delivered source. Do not hash an incomplete declared list
and claim it is a complete Nix closure. No central S3 definition/proposal API returns.

Both runtimes share preparation, readiness and signed-cache verification. Preserve
hit/warm/miss/disabled/error meanings. Warm paths only seed work; they are not the
current environment. npm/pnpm/Gradle/Cargo caches are separate. Application test
verdicts and approvals are never reused from an environment cache.

### Run handle, status and evidence

Return a versioned handle containing run ID, request ID/digest, transport, exact
engine/workflow/source identities and available provider reference/URL. Status has
bounded states such as dispatching, queued, preparing, running, completed, failed,
canceled and uncertain; preserve the provider's separate status and conclusion.
Methodology acceptance is a separate result, never inferred from a green job.

Persist launch intent before effects and provider receipt after known dispatch.
Reuse existing private evidence storage for durable remote state. Local records
live in an explicit private state directory, outside disposable containers. A new
run never overwrites another run's evidence. Inspect returns compact references,
timings, role/native identities, checks and cleanup facts, with missing/truncated
coverage explicit. Raw transcripts, credentials and OTLP remain private; never
upload GitHub Actions artifacts, including trace-context metadata.

## Design

```mermaid
flowchart TD
  CLI[CLI or RPC caller] --> Contract[Strict request and durable run operations]
  Contract --> Docker[Docker transport]
  Contract --> Dispatch[GitHub Actions transport]
  Docker --> Entry[Shared in-environment entry]
  Dispatch --> Explicit[Explicit workflow Actions entry]
  Explicit --> Entry
  Dispatch --> Task[Agent-directed task Actions entry]
  Task --> Chooser[Authorized chooser records graph and inputs]
  Chooser --> Entry
  Entry --> Prepare[Shared Nix preparation and capability readiness]
  Prepare --> SpecKit[Pinned Spec Kit graph and Pi roles]
  SpecKit --> Evidence[Private run state and native evidence]
```

The transport owns launch/status/cancel mechanics. The shared entry owns execution
integration; Spec Kit owns scheduling. Selected methodology owns acceptance and
human approvals. Devframe, if used, exposes these same functions without becoming
a scheduler or a second store of workflow authority.

Docker starts the application with `docker run --rm`; all owned service/debug
containers also use `--rm`. Cleanup is scoped to run-owned IDs. Never prune a shared
daemon. Actions uses its provider-created job container and invokes the same entry
inside it; do not nest the application Docker wrapper inside the Actions job.
Pin the shared package/image by exact version/digest and record actual provenance.

### Adding a workflow

A graph author supplies Spec Kit YAML, prompts and declared capability requirements.
The caller selects its exact Git revision and inputs. A thin host registry may
validate supported capability kinds and adapters; it must not hardcode every graph
ID or choose a methodology from task prose. New resource capabilities get one
reusable adapter. A graph with existing capabilities must run without a new CLI
subcommand, copied launcher or dedicated GitHub workflow. Separate agent-directed
and explicit entrypoints share execution code. A four-evaluator review graph is a
configuration change, not a new execution backend.

## Build plan and acceptance

1. Implement the common request/handle/status records, strict validation and local
   CLI help/JSON behavior. Extract/reuse existing bounded process, engine, source,
   session and evidence code. Exercise a small supported graph through that entry.
2. Wire Docker and explicit Actions transports to the same entry. Dispatch one
   actual pinned graph and inspect native agent/check evidence and cleanup. Preserve
   effect reconciliation, cancellation and source authority at the transport boundary.
3. Add the second thin Actions task entry and its designated chooser, recording the
   exact selected graph/inputs. Keep chooser bootstrap light; prepare heavy tools
   after selection. No extra chooser is inserted into explicit mode.
4. Connect complete Git recipe preparation/resolution and optional recipe input.
   If a capability is not yet implemented, reject it clearly and document that
   milestone gap instead of silently ignoring a flag or falling back to legacy setup.

Each chunk needs meaningful regression checks and independent candidate-bound
review. Required cases: malformed/unknown input; identical duplicate vs conflicting
request; uncertain provider dispatch; active and terminal cancellation; caller wait
timeout; unsupported platform/capability; recipe omission/hit/miss/change/error;
credential separation; untruncated native evidence or explicit limits; owned cleanup.
Use deterministic fake provider tests for edge cases plus real Docker/Actions
acceptance. Do not rerun uncertain model/provider effects merely to obtain a green run.

Demonstrate adding a second fixture graph using existing capabilities without host
graph-ID changes, then run it through the same client. Document exact installed
commands, configuration and remaining gaps. Mock-only success must not be described
as hosted or native Nix acceptance. The CI assignment may deliver reviewed milestones
and report a bounded remainder; it must not claim the entire target is complete when
only a parser or dispatcher exists.

## Concerns and expansions

Published npm distribution, first-class agent identities and a richer workflow
catalog/UI follow the working vertical slice. MCP/web exposure through Devframe
must use scoped functions and explicitly selected shared state; default discovery
does not grant authority. Keep dependency and CI integrity pins explicit. No new
service, queue or RPC daemon is required merely to submit a GitHub Actions run.
