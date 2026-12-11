# Portable environment benchmark

Local Linux/amd64 prototype owned by `task-3vt.34.16.10`. The host launcher uses
Node built-ins and Docker; the in-container core prepares pinned Nix profiles and
checks Pi/native Spec Kit runtime readiness. This is not a model-backed workflow
or application qualification. Spec Kit remains the execution engine. Each workflow's
selected methodology owns its approvals; QRSPI names one specific methodology.

## Run

Use Node 22.19+ and a reachable Docker daemon. From the repository root:

```sh
node --experimental-strip-types benchmarks/environment/src/cli.ts build --output benchmarks/environment/.state/build-01
node --experimental-strip-types benchmarks/environment/src/cli.ts compare --output benchmarks/environment/.state/web-01
node --experimental-strip-types benchmarks/environment/src/cli.ts inspect --output benchmarks/environment/.state/web-01
```

`build` and `compare` require a **new** output directory. Source changes produce new
image tags, so rebuild before comparing. Inspection only writes `inspection.json`;
it preserves original traces, results and failure evidence.

Options for `compare`:

- `--variant runtime-install|prepared-core`: omit for both; repeated pairs alternate order.
- `--workload web|android`: default `web`.
- `--policy lookahead|demand|sequential`: default `lookahead`.
- `--runs N`: 1–20 trials, default 1.
- `--docker none|host|dind`: default `none`.
- `--seconds N`: individual host-command timeout, default 3600, maximum 14400.

Example Docker development-capability test:

```sh
node --experimental-strip-types benchmarks/environment/src/cli.ts compare \
  --variant prepared-core --workload web --docker dind \
  --output benchmarks/environment/.state/web-dind-01
```

`host` explicitly mounts `/var/run/docker.sock`. `dind` creates a digest-pinned
privileged service with a per-run Docker network, no published TCP port and the
`vfs` storage driver. These modes change daemon/cache provenance. The runner stays
inside its application container; the service supplies development Docker access.
The probe checks daemon connectivity/version, Compose executable version, a real
image build with a sent build context, and `docker run --rm`. It does not yet test
Compose orchestration or shared-path bind mounts.

Local application, service and probe containers use `--rm`. Cleanup attempts all
UUID-owned resources even after a cleanup operation fails. Images and external
evidence remain; no shared-daemon pruning occurs. Application containers use 2 CPU
and 6 GiB; the separate DinD service currently has no equivalent resource limit.

## What is measured

`toolchain.json`, the agent pnpm lock and fixture Nix flake lock pin the inputs.
The Dockerfile has two targets: minimal Ubuntu with runtime-installed prerequisites,
and a prepared core with the same versions/probes. Project tool closures are fetched
separately. The Docker client profile explicitly selects Docker 29 because the
pinned package set's default client is unsupported Docker 28.

Preparation is owned by the run and deduplicated by capability. With look-ahead,
the heavy profile starts before source inspection; commands wait for immutable
ready profile paths. Cancelling one waiter does not cancel shared preparation.

The web fixture runs AST linting, Node tests and headless Chromium against a local
HTTP page. Android compiles a Java activity against API 35 with JDK 17; this is not
an APK/Gradle build, emulator/device test or Alohak acceptance.

Host/container traces record bootstrap, Nix, agent runtime, collector readiness,
source inspection, first check, heavy check, Docker readiness and required-work
completion. Collector readiness requires a persisted OTLP span. Inspection checks
saved spans against collector output, including failed/missing spans. Native Nix
activity spans report client-observed transfers, not bytes; overlapping durations
must not be summed as wall-clock setup time.

Raw command logs, OTLP and native results remain in private ignored `.state`
directories outside removable containers. No GitHub Actions artifacts are used.
Private S3 export is not configured in this local prototype. CI must use the
existing private evidence sink; provider-created job-container adapters are pending.

## Observed local results

Single runs on native amd64, image-present, fresh container Nix state apart from
bootstrap image paths. All timings below are elapsed seconds from run origin and
include OTel setup. They are neither registry-pull nor statistically repeated data.

| Run | Agent + Nix + OTel | First check | Heavy result | Docker result |
| --- | ---: | ---: | ---: | ---: |
| Web runtime-install | 66.035 | 150.646 | 184.164 | — |
| Web prepared-core | 9.218 | 88.517 | 129.309 | — |
| Android prepared-core, separate retry | 4.771 | 90.716 | 458.828 | — |
| Web prepared-core + DinD | 5.949 | 110.014 | 143.056 | 156.244 |
| Web prepared-core + DinD, follow-up | 6.352 | 84.577 | 116.896 | 132.358 |

The web pair and Android retry used source hash
`1167f3b051ef87a23ed5ab46e1c771ed9b03d83142b7680241121a7576af6c0b`.
The Android runtime-install run also passed (548.119 seconds including outer
finalization); the paired prepared run hit the outer command deadline, so the later
prepared success is not treated as paired comparison data.

The successful DinD run used source hash
`081375523582e3dc6e1201d575f9799d4af6702a70aaf30e79d4476dc6449995`.
Collector inspection found 1,175 unique spans, zero missing and zero failed, with
770 native transfer activities. Prepared Android inspection found 865 spans, zero
missing and zero failed. No owned containers or networks remained after DinD.
The completed DinD follow-up used the same source hash and verified 1,174 spans,
zero missing and zero failed, with 769 transfer activities and owned-resource cleanup.
These two runs do not establish statistical performance acceptance.

For the DinD-source build, runtime/prepared image sizes were 117,847,404 and
1,511,990,196 bytes; build times were 1.269 and 220.155 seconds with build cache
enabled, not assumed cold. Image sizes are not registry transfer sizes. Preparation
cost is reported separately from per-run startup; no baseline winner is selected.

Verification: `pnpm test` in `benchmarks/environment/` exercises shared readiness, cancellation,
native activity parsing, OTLP rejection, command failures, cleanup failures and
non-destructive evidence inspection. Six tests pass. Strict TypeScript checking
also passes using the workspace's existing compiler and Node declarations.

Remaining acceptance includes repeated paired policies, image-pull measurement,
warm/offline stores, provider-owned Actions/GitLab/Gitea job containers, preloaded
hosts, scoped skills/MCP integration, signed-cache qualification and model-backed
execution through a generic runner entry. The initial baseline decision remains open.

## Review workflow integration

The local-review pilot in `agent-workflows/review.yml` uses the same pinned
Spec Kit/Pi releases. A live manual composition reused the prepared-core image:
bootstrap/web checks ran first, then two reviewers and a tester ran against an exact
fixture candidate with real inference. All three approved, the tester ran three
passing tests using Nix-provided Node, and cleanup passed. The pilot retained three
recovered malformed tool calls. Private evidence was persisted to S3. This is
workflow feasibility evidence, not a review of this runner's own source.

The generic integration remains under `task-16a.9`. It must package the shared
hosted adapters, their locked dependencies and workflow YAML; select the installed
Spec Kit/Pi executables; expose source Git metadata; and preserve role-scoped
Docker/Nix settings while excluding inference credentials from role shell commands.
The manual pilot has separate bootstrap and role traces. Unified tracing, a reusable
workflow invocation and failure/cancellation acceptance remain pending.
