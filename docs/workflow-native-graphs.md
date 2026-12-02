# Native graph execution: lane A bounded slice

The portable explicit-workflow entry now accepts native pinned Spec Kit graphs.
This extends, rather than replaces, the v1 Request and Runs lifecycle. No chooser,
new run store, provider, publication, delivery, retention or approval path is added.
Existing capability-profile fixtures remain compatible; new graphs should use
native steps rather than the compatibility compiler.

## Authoring

Declare exact Git resources in `x-portable.files`, string input names in
`x-portable.inputs`, and Pi selections in `x-portable.native`. For example:

```yaml
schema_version: '1.0'
workflow: {id: investigate, name: Investigation, version: 0.1.0}
inputs: {}
x-portable:
  inputs: []
  files: [agent/settings.json, agent/SKILL.md]
  native:
    analyst: {cwd: ., config: agent/settings.json}
steps:
  - id: inspect
    type: prompt
    integration: pi
    model: your-operator-configured-model
    prompt: |-
      @native:analyst:investigator
      Investigate the pinned resources; report evidence and limitations.
    capture: true
    capture_max_bytes: 16384
    timeout: 60
```

Use the existing CLI's trusted binding with `pi-native`, explicit native tool/MCP
ceilings and exact source/workspace pins. Settings select explicit SKILL.md files
and defaultTools; executable graph-owned extensions/project `.pi` settings are
not allowed. Inputs are supplied with native `--input`, not substituted by the
host into YAML. The graph's prompt, model, loop, branch and fan-out structures
are passed to Spec Kit unchanged. Pi receives Spec Kit's resolved per-step model.
The authorization walk never evaluates an expression or schedules work.

Supported native control steps are `fan-out`, `fan-in`, `if`, `while`, and
`do-while`. Fan-out concurrency is at most four, loop bounds at most sixteen,
with bounded depth and static step count. Spec Kit owns expression evaluation,
iteration, aggregation, errors and transitions. Unsupported step types reject,
including arbitrary shell commands, nested workflows and delegation. A native
shell step may invoke only `"$WORKFLOW_CAPABILITY" test declared/path.mjs`, with
`strict: true` and a positive timeout, under `execute-tests` authority. The
trusted helper runs Node's test runner with a credential-free environment.
Workflow-owned test resources decide assertions, not shared host code. Test
runner output is TAP: do not declare `output_format: json` for it.

Run roots, manifests, engine histories and Pi transcripts are private evidence.
No raw payload publication to Documents or Actions artifacts is introduced.
Each Pi invocation gets a fresh HOME/session and a digest-verified source
snapshot. Native read/MCP/codemode enforcement remains the existing operator
ceiling. Trusted test code is **not an OS sandbox** and must not be hostile.
The outer timeout/cancellation and uncertainty semantics remain unchanged.

## Proof and remaining scope

`workflow-native.test.ts` runs the actual uv-locked Spec Kit commit
`980b3d027f4bd7958c35f97f618d854b41320e3f` and npm-locked Pi 1.5.2 against a local
synthetic inference/MCP service. The development fixture implements an isolated source edit, fans out three read-only
reviews, and executes workflow-owned tests; alpha additionally exercises parallel source evaluation;
beta is sequential read-only investigation with a do-while and conditional
synthesis consuming the private collection output. They differ structurally, not merely by role/graph names. Tests
compare executed native steps with pinned source, check resolved roles, loaded
skills, source pins, direct/nested tool denials and cancellation. Local tests
also exercise successful/rejected workflow-owned test assertions, nonempty native
inputs, distinguishable per-step models, actual evidence-driven repeated iterations,
both conditional branches and a workflow-owned bound-exhaustion rejection.
Spec Kit completes loops at their bound; authors must provide an explicit terminal
acceptance gate rather than assuming bound exhaustion is an engine failure. Fixtures are
not live-provider or deployment evidence.

This is **not qualification of the complete supervised auto-delivery lane**.
`fixtures/native/development/workflow.yml` now demonstrates source-editing
execution, not publication or delivery. Its three synthetic review calls exercise
fan-out and workflow-owned verdict gating, not independent exact-SHA approvals. Arbitrary workflow-local
executable helpers, multiple source members, Docker/Actions/browser/Devframe
qualification and live provider runs remain unsupported here. Existing accepted development delivery/finalization is
untouched; no delivery success is inferred from fixture completion. Publication,
non-force destination landing, independent three-reviewer/tester exact-SHA gates
and new schema2 auto-delivery assignment configuration remain host/parent work.
No role approval is claimed by this implementation.

## Reproduction

Use the existing project setup (no unrelated Nix migration):

```sh
npm ci --prefix .github/qrspi-hosted --ignore-scripts --no-audit --no-fund
uv sync --project .github/qrspi-spec-kit --frozen --python 3.12.16 --no-dev
cd .github/qrspi-hosted
npm run check
npm test
```

This uses Node 22.23.4 and uv 0.13.7 as in hosted CI. `npm test` is the full
normal-concurrency hosted suite, not a serial substitute. Optional production
review-contract tests additionally require the pinned github-ultimate source
and its frozen dependencies; skipped tests must be reported, not counted as
qualified. No live credentials are needed for the native regression test.

## Isolated editing and private results

A native selection may declare `writable: [exact/source/path]`. The operator's
trusted `native.writePaths` must independently include each path, and both
settings and `native.tools` must include `native_edit`. This is a tool ceiling
inside existing `pi-native`, not a new Request capability or identity. Only
existing declared regular source resources can be replaced (64 KB per call).
Selected settings, MCP configurations and skills are immutable across all
selections. Edits affect only the private execution root and the editing
session's snapshot, never the bound checkout or Git. Later sessions copy the
edited run resources; original Git digests remain in private provenance. Readers
have no edit tool. Workflows must sequence edits before readers/tests; concurrent
writers to the same path are not a supported conflict-resolution mechanism.
There is no new commit, source publication or delivery tool.

`workflow-pi.ts` returns up to 8192 bytes of final assistant text as `result` in
its private captured JSON stdout. Downstream native prompts can consume
`{{ steps.collect.output.stdout }}` as beta does. These are untrusted findings,
not acceptance or authority. Output, engine history, edited source, transcripts
and tool audits stay in the run's private evidence; no public projection is added.
The trusted extension enforces paths, including nested codemode calls. Like the
existing tool boundary, this is not a hostile-code OS sandbox.

## Development fixture review acceptance

The development graph runs its source tests, then uses native fan-in to decode
all three ordered fan-out capture envelopes with Spec Kit's `from_json` filter.
Its native condition requires exactly three results and an exact `APPROVE` final
text from each reviewer; rejection, empty text or qualified/ambiguous approval
runs the declared credential-free `reject.mjs` helper and fails execution.
Malformed capture JSON fails the native aggregation instead. These rules live
only in the workflow/prompt/helper, not in shared TypeScript or a role registry.
The fixed three-review policy belongs to this fixture, not the executor.

The synthetic regression exercises every reviewer veto independently while the
edited value passes tests, plus empty and ambiguous verdicts. It checks private
native state for completed tests and failed rejection, and verifies that the
rejected isolated source is retained. An all-approve control completes, still
with `methodologyAcceptance: null`. These synthetic verdicts do not establish
independent source reviews, live inference, publication or destination landing.
