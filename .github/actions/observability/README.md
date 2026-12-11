# Shared job observability

One setup action for CargoWall network auditing and Thoth job/step/shell
telemetry. Use it once per job, before checkout:

```yaml
permissions:
  contents: read
  actions: read

steps:
  - uses: mickmister/gh-agentic-workflows/.github/actions/observability@vk/46e5-vd-multi-instanc
    with:
      profile: light
      service-name: my-project-build
      s3-url: ${{ secrets.S3_CACHE_URL }}
      s3-region: ${{ secrets.S3_CACHE_REGION }}
      s3-bucket: ${{ secrets.S3_CACHE_BUCKET }}
      s3-prefix: ${{ secrets.S3_CACHE_PREFIX }}
      s3-path-style: ${{ secrets.S3_CACHE_PATH_STYLE }}
      s3-access-key-id: ${{ secrets.S3_CACHE_ACCESS_KEY_ID }}
      s3-secret-access-key: ${{ secrets.S3_CACHE_SECRET_ACCESS_KEY }}
  - uses: actions/checkout@v4
  - run: ./build.sh
```

The branch reference is the integration channel; consumers can pin a tested
commit SHA. Other composite actions can include the same remote `uses` step.
This repository is the canonical action source; `github-ultimate` and other
repositories consume this version rather than copying its implementation.
Always reference this action remotely, including from its own repository:
`uses: ./.github/actions/observability` cannot run pre-hooks before checkout.
An enclosing composite must also be remotely referenced to preserve pre-hooks.

## Workflow inputs

An action's `with` values can come directly from `workflow_dispatch` or
`workflow_call` inputs. For example, in a reusable workflow:

```yaml
on:
  workflow_call:
    inputs:
      observability-profile:
        type: string
        default: light
      service-name:
        type: string
        default: application-ci
jobs:
  build:
    runs-on: ubuntu-24.04
    permissions:
      contents: read
      actions: read
    steps:
      - uses: mickmister/gh-agentic-workflows/.github/actions/observability@vk/46e5-vd-multi-instanc
        with:
          profile: ${{ inputs.observability-profile }}
          service-name: ${{ inputs.service-name }}
      # checkout and application steps follow
```

| Input | Default | Purpose |
| --- | --- | --- |
| `profile` | `light` | `light` retains shell/step telemetry; `full` adds deep runtime injection and subprocess/signal observation. |
| `service-name` | `<repository>-ci` | OpenTelemetry service identity. |
| `network-mode` | `audit` | `audit` records connections; `enforce` applies CargoWall filtering. |
| `allowed-hosts` / `allowed-cidrs` | empty | Multiline network allowlists. GitHub infrastructure defaults remain enabled. |
| `fail-on-unsupported` | `true` | Fail if CargoWall cannot activate. |
| `telemetry-cache` | `true` | Cache Thoth dependencies/instrumentation. |
| `shutdown-timeout` | `60` | Thoth cleanup budget in seconds. |

The `network-supported` output reports CargoWall activation. CargoWall remains
offline (no CodeCargo API traffic); Thoth self-monitoring is disabled and its
default GitHub-token redaction is retained. All three telemetry signals use
the private OTLP receiver and S3 publication/readback. Supply the existing
`s3-*` inputs in each caller, including reusable workflows. See
[`docs/observability.md`](../../../docs/observability.md) for storage and redaction requirements.

## Lifecycle and evidence

Remote nested pre-hooks prepare the private receiver, then initialize CargoWall
through its generated `/pre` action, then Thoth, before ordinary job steps.
CargoWall's main hook only publishes the completed startup result; it does not
initialize again. Post-hooks clean up Thoth first, then report CargoWall status,
then publish the final private payload. Thoth exports its
configuration through `GITHUB_ENV`, so the selected profile covers subsequent
steps. Input validation in the composite main phase occurs after pre-hooks;
use workflow choice inputs to constrain interactive selections.

Use an Ubuntu 24.04 VM with the permissions above. When using `full`, privileged
installers need both `OTEL_SHELL_CONFIG_OBSERVE_SUBPROCESSES: 'FALSE'` and
`OTEL_SHELL_CONFIG_OBSERVE_SIGNALS: 'FALSE'` on that installer step to allow
nested sudo. `light` already disables both.

Thoth artifacts and CargoWall public audit summaries are disabled. The private
transport moves the live daemon log away from CargoWall's public cleanup-tail
path and archives it with the audit JSONL and telemetry after the other post
hooks. Do not add workflow artifact uploads. Use a unique `job-instance` for
each matrix job so private payloads cannot overwrite each other.

The manual smoke workflow also uses a remotely pinned native action probe.
It checks readiness before its pre-hook request and the same daemon identity
through main and post. The final verify job correlates all three requests by
PID, destination address, port and time in the archived private audit data.
`workspace-context` is optional for this standalone smoke; supply it to retain
the additional native execution-link publication checks. Without it, no
workspace association or native session evidence is claimed.

The smoke also invokes the regular CargoWall root action directly in a separate
job. A producer step proves CargoWall is absent and supplies JSON inputs and
step environment values that must be evaluated only when the action's main step
runs. The test checks both `supported` and the actual daemon `pid` output,
captures subsequent main/post requests in the final private archive, and checks
one initialization and normal post cleanup. Unlike `/pre`, the regular action
does not cover Thoth installation or any other earlier pre-hook traffic.

## Adoption

`.github/workflows/observability-smoke.yml` exercises same-repository use with
both profiles; `github-ultimate` runs the cross-repository smoke and production
build/browser/Pages consumers. Prefer `light` for mechanical CI. Select `full`
explicitly for agent workflows when deep process/runtime traces are useful.
Existing agent workflows can adopt the same setup step without changing their
entrypoint or persistence contracts. Each job needs the permissions and private
storage inputs described above. Keep consumer references pinned to a tested
source SHA when promoting changes; the branch reference is for integration.
