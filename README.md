# gh-agentic-workflows

GitHub-native agent workflows built on **Spec Kit**, its pinned **Pi** integration,
and **nugs** for durable workspace context and authored review resources.
Private S3 holds execution state, native sessions and telemetry.

## Start here

- [Hosted workspace process](.github/qrspi-hosted/README.md): authenticated inputs,
  workspace restoration, setup, scoped capabilities and immutable human feedback.
- [Spec Kit runtime](.github/qrspi-spec-kit/README.md): frozen installation,
  canonical mini-workflows, evidence and current qualification limits.
- [Local agent workflows](.github/agent-workflows/README.md): three-agent review
  pilot, native per-role model selection and callback-based completion.
- [QRSPI methodology](agent-workflows/README.md): vendored prompts, generated
  runtime files and upstream provenance.
- [Shared observability action](.github/actions/observability/README.md): reusable
  network auditing and private OpenTelemetry capture.

`.github/workflows/qrspi-process.yml` supports manual and reusable workflow calls.
It has one execution path: Spec Kit. The current production QRSPI entry supports
source-disabled conversation and canonical intake phases. The disposable
[multi-agent smoke](.github/qrspi-spec-kit/MULTI-AGENT-SMOKE.md) demonstrates source
editing but is not a general coding service. The separate
[callable development workflow](.github/development/README.md) implements the bounded
implementer plus parallel two-reviewers/tester method. Its current hosted acceptance
is recorded under `task-cx3`; it is independent of full QRSPI.

## Supported execution and shared capabilities

Use Spec Kit checkpoints and its pinned Pi integration for start/resume. Input
validation rejects unsupported checkpoint schemas; existing historical records
are never silently migrated or replayed. The `agentic-entry.yml` caller retains
its workspace-persistence purpose; comment presentation alone is not dispatch.

`packages/workflow-tools` contains the integrated Devframe capability foundation.
Complete runtime bindings, shared admission, multi-repository source vectors,
deployment-owned workflow authoring, direct browser integration and coordinated
release remain tracked under `task-16a.12.7`. A working definition/adapter fixture
does not establish the full operational cutover or global MCP installation.

The current operational workspace CLI is published `@mickmister/nugs`; Documents
remain Git-backed and tasks use native Beads/Dolt. The Backlog-first document
revision proof and eventual S3-backed migration are owned by
[workspace-nuggets #2](https://github.com/mickmister/workspace-nuggets/issues/2).
Keep trusted fresh-runner bindings and current tracker access until their
replacements pass parity/import acceptance. Source consolidation, deployment
plugins and background chief-of-staff scheduling have separate delivery gates.

## Checks

```sh
npm ci --prefix .github/qrspi-hosted --ignore-scripts --no-audit --no-fund
uv sync --project .github/qrspi-spec-kit --frozen --python 3.12.16 --no-dev
npm run check --prefix .github/qrspi-hosted
npm test --prefix .github/qrspi-hosted
```

Native engine tests use the pinned runtime and synthetic inference. Hosted live
execution and methodology acceptance require their own retained evidence.
