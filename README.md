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
npm ci --ignore-scripts --no-audit --no-fund
npm ci --prefix packages/workflow-tools --ignore-scripts --no-audit --no-fund
npm ci --prefix .github/qrspi-hosted --ignore-scripts --no-audit --no-fund
uv sync --project .github/qrspi-spec-kit --frozen --python 3.12.16 --no-dev
npm run check
npm test --prefix .github/qrspi-hosted
```

Native engine tests use the pinned runtime and synthetic inference. Hosted live
execution and methodology acceptance require their own retained evidence.

### Vite+ static checks

The root development package pins **Vite+ 1.8.0**. Install it before running
package checks; npm scripts resolve its `vp` binary from the repository root.
`npm run check` runs syntax lint across the hosted runtime, workflow-tools,
`poc/workflow-v2-proof` and runner, then type-aware lint/type checks in the two
existing TypeScript projects and the v2 proof. `npm run check:v2` checks all
26 proof TypeScript files using its explicit tsconfig, which extends hosted
NodeNext settings and uses the hosted package's pinned Node types. Install both
existing package dependencies first. New package layouts should extend the root
lint script and provide an explicit tsconfig.

`check:tsc` in each typed package retains the original TypeScript compiler for
comparison/debugging. Tests still use Node, and bundles still use esbuild.
`vp test` is Vitest, not an alias for our Node test scripts; use `npm test`.
Formatting is deliberately skipped with `--no-fmt`, avoiding a source-wide
formatting rewrite. Checks now use `--deny-warnings`: the root syntax lint and
all three typed targets have zero-warning baselines. The test-only floating
promise exception names the `test` declaration from Node's package; arbitrary
unhandled promises in test files still fail. Control-character validation,
literal Spec Kit `then` data and finalization throws have line-level documented
exceptions. Finalization failures deliberately override provisional success.

The latest release tested, 1.9.0, bundled Oxlint 1.96.0 which crashed with SIGILL
even for `--version` on this older VM (no AVX2 exposed). Oxlint 1.94.0 bundled in
1.8.0 runs here. This is observed compatibility, not a confirmed CPU root cause.
Follow-up isolated this regression to native-module initialization: published
Oxlint 1.94.0 loads, but 1.95.0 and 1.96.0 raise SIGILL when their Linux x64 GNU
bindings are directly required from an empty temporary directory. CLI flags and
project config are not involved. No exact instruction/CPU cause is confirmed.
Keep the version and lockfile explicit when testing an upgrade.

Whole-job observations do not establish a CI speedup. The adjacent pre-adoption
run [48133534922](https://github.com/mickmister/gh-agentic-workflows/actions/runs/48133534922)
took 417 s; adopted run
[48138627723](https://github.com/mickmister/gh-agentic-workflows/actions/runs/48138627723)
took 421 s. Synthetic integration consumed 369/372 s respectively. Root Vite+
installation added 4 s; hosted checking fell from 6 to 1 s. Other preceding jobs
were 502, 495 and 427 s on different source revisions/runners, so do not treat
that spread as a controlled comparison. Dependency caching is deferred: saving
at most this 4 s installation alone would not address the dominant test cost,
and no cache hit-rate or restore-time benefit has been measured.

#### Measured comparison (2026-12-08)

Three sequential rounds on the same Linux x64 VM, Node 22.23.5, six exposed CPUs
(Intel i7-3720QM model). Dependencies were already installed; fresh processes,
no task-result caching, first sample included, ordinary filesystem caches warm.
These are local check timings, not GitHub Actions wall-clock or install timings.

| Scope | Original `tsc --noEmit` median | Vite+ lint + type check median | Speedup |
| --- | ---: | ---: | ---: |
| workflow-tools | 8.367 s | 1.213 s | 6.9× |
| hosted runtime | 21.049 s | 1.940 s | 10.9× |

All samples passed. Additional root syntax lint median: **1.011 s**. Samples
(milliseconds): tools tsc `[8389,8367,7234]`, vp `[1170,1865,1213]`; hosted tsc
`[21167,21049,20065]`, vp `[1991,1940,1914]`; root lint `[1020,1011,999]`.
Vite+ does additional lint work; compiler implementations differ, so these are
not a proof of complete diagnostic equivalence. Temporary TS2322 probes failed
in both projects and were removed. The existing 50 workflow-tools tests and
both zero-external-import bundles passed.

Reproduce after the three installs above:

```sh
node --experimental-strip-types scripts/benchmark-checks.ts
```

Setup research: [manual local installation](https://viteplus.dev/guide/local-cli),
[migration](https://viteplus.dev/guide/migrate),
[checks](https://viteplus.dev/guide/check), and
[linting](https://viteplus.dev/guide/lint). These projects do not use Vite/Vitest
for their existing build/test paths, so adoption is static-check-only.
