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
synthetic inference/MCP service. Alpha exercises parallel source evaluation;
beta is sequential read-only investigation with a do-while and conditional
synthesis. They differ structurally, not merely by role/graph names. Tests
compare executed native steps with pinned source, check resolved roles, loaded
skills, source pins, direct/nested tool denials and cancellation. Local tests
also exercise successful/rejected workflow-owned test assertions. Fixtures are
not live-provider or deployment evidence.

This is **not the completed supervised auto-delivery development lane**. Alpha
is an evaluation fixture, not source-editing development. Native edit-enabled
source sessions, arbitrary workflow-local executable helpers, multiple source
members, Docker/Actions/browser/Devframe qualification and live provider runs
remain unsupported here. Existing accepted development delivery/finalization is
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
