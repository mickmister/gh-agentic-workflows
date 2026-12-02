# Local agent workflows

## Hosted SDD human checkpoints

`sdd-start.yml` and `sdd-continue.yml` run through the shared
`workflow-process.yml` Actions entry. The first-party `extensions/reviews`
extension supplies request, inspect and reconcile commands. See
[hosted SDD reviews](../../docs/sdd-hosted-reviews.md) for inputs, feedback
validation, retention and current qualification limits.

## Pinned bundle review

`bundle-review.yml` runs three independent document reviewers. Its authored role
items specify focus and model; the shared adapter does not score or select findings.
It reuses Spec Kit fan-out/fan-in, the pinned Pi launcher, scoped Unix-socket tools,
native-session verification and bounded process execution. There is no tester or
source modification in this graph.

```sh
WORKFLOW_SPECIFY=/opt/spec-kit/.venv/bin/specify \
  node --experimental-strip-types .github/qrspi-hosted/bundle-review-run.ts \
  VERIFIED_BUNDLE_JSON NEW_PRIVATE_OUTPUT
GITHUB_ULTIMATE_ROOT=PINNED_COMPATIBLE_CHECKOUT WORKSPACE_ROOT=BOUND_WORKSPACE \
  node --experimental-strip-types .github/qrspi-hosted/bundle-review-publish.ts \
  NEW_PRIVATE_OUTPUT
```

The trusted caller captures a published document-only request and exact member
pins/bytes as `{request:{pin,text},members:[{id,pin,text}]}`. Blob hashes are checked
before models run. Each reviewer can read that bundle and submit member-bound
comments once; it has no shell, source write, delegation or storage credentials.
Submission queues local feedback. After native settlement the trusted publisher
validates production review schemas and persists separate immutable responses with
exact request pins and readback verification. An uncertain publication requires
inspection; do not blindly replay it.

The current review schema accepts GitHub principals, not first-class agent
principals. Responses therefore use the actual authenticated publishing account,
with explicit AI role/model/native-session provenance in every comment. They are
not three human identities or human approvals. Publication does not dispatch a
continuation. Raw native/command evidence belongs in private S3, not Documents or
Actions artifacts. This entry is usable from a configured job, but a dedicated
Actions adapter and hosted acceptance are not yet provided by it.

New workflows should reuse the same engine, launcher and capability adapters.
New graphs/role focuses should primarily be YAML and prompts. A new resource
capability, such as bundle feedback submission, needs host code once; hundreds of
workflows should not require hundreds of copied launchers or Actions files.

The development request accepts `reviewers: 3` to run three independent source
reviewers plus the tester after implementation. Omit it (or use `2`) for the
existing two-reviewer configuration. The same Spec Kit graph, Pi launcher and
candidate/evidence adapters handle both; all configured approvals and successful
required tester checks are necessary. Adding this role does not add an engine or
copy an Actions workflow. The buildable target CLI contract is in
[`docs/workflow-cli-spec.md`](../../docs/workflow-cli-spec.md).

Delivery consumes the same configured evaluator set as the development methodology;
it does not impose a separate three-receipt rule. Exact candidate decisions, distinct
sessions, successful required checks and matching cycle history remain mandatory.
Source publication still uses durable effect intents and read-only reconciliation.

The initial review assignment embeds compact source, verification and environment
records. Returning those records through the assignment tool counts as evidence
coverage; partial paginated reads do not. Missing records do not create coverage.
The report author can inspect additional scoped evidence without waiting for the
deferred interview. Deep readers can request `view: "summary"` for role archives;
these are explicitly sampled native observations, not complete transcript coverage.
Completed mini-workflow archives reference already-streamed Pi stdout by session
and trace instead of copying the root stdout spool. Native sessions, stderr and
existing evidence bounds remain intact.

The target runtime API is one client accepting the same pinned workflow, inputs,
source/config references and execution policy with either `docker` or
`github-actions` as its transport. The Docker adapter creates a disposable container;
the Actions adapter dispatches the explicit workflow entrypoint described below.
Its provider-created container runs the same in-environment entry. Neither adapter
owns toolchain selection or a second Nix installer. Shared recipe identity, signed-cache restore and staged
capability preparation must apply in both environments, with actual image/store
warmth and provider differences recorded. This unified client and Actions adapter
are not implemented by the bundle-review entry yet.

### Optional Nix recipe input

The common run request should accept optional `nixRecipeId`; an illustrative CLI
flag is `--nix-recipe <id>`. This input applies to Docker and both CI entrypoints.
It selects an exact requested starting environment, not a mutable alias or a grant
of additional capabilities. The host resolves its pinned configuration/input
manifest, checks authorization and platform, and looks up verified cached outputs.
A cache miss can still realize the same recipe from its pinned inputs; an unknown
recipe, platform mismatch or signature/access failure must remain distinguishable.

When omitted, the agent can discover, choose or create its Nix configuration under
the configured policy; no pre-existing recipe or proposal ceremony is required.
An agent may extend or replace the starting configuration when authorized, but
changed inputs produce a new recorded recipe identity. Never report the new
environment under the supplied old recipe ID. Record requested and actually used
recipes separately, retaining workflow/source/lock provenance. This optional field
is part of the planned unified API, not a flag accepted by the current bundle entry.

### Two distinct GitHub Actions entrypoints

These are required design contracts, not additional hosted-qualified workflows yet:

| Entrypoint | Input | Who chooses the Spec Kit workflow? |
| --- | --- | --- |
| Agent-directed CI task | Task/instructions, authorized workspace/source/config context, execution policy | The CI agent inspects context and chooses a workflow and inputs. |
| Explicit Spec Kit dispatch | Exact workflow reference/revision and inputs, source/config context, execution policy | The local caller already chose; CI executes that selection. |

Keep two GitHub workflow entrypoints rather than disguising the choice behind
framework heuristics or forcing an extra selection agent into explicit dispatch.
The agent-directed entry first starts an authorized orchestration agent. It can
discover/read allowed workflow definitions and request their execution; this is not
a delegation capability automatically granted to every reviewer or worker. Record
the agent's selected workflow revision and inputs before execution. Invalid explicit
requests fail structurally instead of being silently rerouted through a chooser.

Both entrypoints reuse one execution implementation and the same request/run-handle
contracts, Spec Kit/Pi integration, container packaging, source isolation, Nix
recipe/cache/readiness, cancellation and private evidence. The chooser can invoke
the shared entry in its existing job; separate child CI runs are not required for
each choice. If a separately authorized child run is requested, retain parent/child
run identities and reconcile dispatch outcomes. Workflow capability authority is
explicit user configuration, not inferred approval from an agent decision.

Prepare the chooser's minimal agent runtime first. Prepare heavier Nix profiles
when its selected workflow requires them; explicit dispatch can request those
known prerequisites immediately. Do not duplicate installers or fetch every
possible workflow toolchain for the chooser. Acceptance must exercise both actual
GitHub entrypoints and show the same selected pinned graph reaching the shared
executor with attributable decisions, correct cache identity and cleanup.

The current environment API and how agents learn it are documented in
[`docs/environment-agent-api.md`](../../docs/environment-agent-api.md).

Spec Kit schedules agents through its pinned Pi integration. QRSPI is a specific
methodology, not a name for the shared runtime. Existing `qrspi-hosted/` and
`qrspi-spec-kit/` paths still contain shared adapters and the frozen dependencies.

`review.yml` runs two independent reviewers and one tester against a committed
candidate. It reuses the development evaluator tools, native-session validation
and candidate-bound receipts. There is no implementer, repair loop, source
publication, integration or human-approval inference. The tester must run a
nonempty set of checks; all checks and all three evaluations must pass.

## Model selection

Use Spec Kit's native `workflow.model` default and prompt-step `model` override.
For a role fan-out, each item can carry its model ID:

```yaml
workflow:
  id: example-review
  name: Example review
  version: 0.1.0
  model: default-model-id
steps:
  - id: reviewers
    type: fan-out
    items:
      - { role: reviewer-1, model: first-model-id }
      - { role: reviewer-2, model: second-model-id }
    max_concurrency: 2
    step:
      id: review
      type: prompt
      integration: pi
      prompt: 'development:{{ item.role }}'
      model: '{{ item.model }}'
```

This illustrates the model fields; the source capability host must also be started.
Spec Kit forwards `--model` to Pi. The development/review launcher now preserves
that choice instead of forcing one environment-selected model. The chosen ID is
retained in each role's allocation record. IDs must be supported by the configured
OpenAI-compatible Chat Completions endpoint. Display names are not model IDs.
This pilot uses one endpoint and credential for all roles, not separate providers.

The pinned Spec Kit release supports only scalar workflow inputs. Consequently,
our callable YAML uses a JSON-string `agents` input, parsed by the native
`from_json` filter, for its role/model list. Its default is authored in YAML; the
local request can override it. The four-agent development definition also accepts
`implementer_model` and `agents` inputs. Empty IDs retain the `WORKFLOW_MODEL`
fallback; `QRSPI_MODEL` remains a compatibility alias. Set explicit IDs to avoid
depending on ambient model selection. Other historical launchers have not gained
per-step model argument support through this pilot.

## Run locally

The initial transport pilot runs in the current Linux environment; Docker is not
required for that check. The shared Docker/Nix runner described below owns the
portable environment direction. This is cooperative
tool isolation, not an OS sandbox. Reviewers receive source-read tools; the tester
also receives command execution in its isolated worktree. Commands do not receive
inference credentials. Only the parent entry may launch the workflow.

From the engine repository:

```sh
npm ci --prefix .github/qrspi-hosted --ignore-scripts
uv sync --project .github/qrspi-spec-kit --frozen --python 3.12.16 --no-dev
```

Configure `INFERENCE_BASE_URL` and `INFERENCE_API_KEY` in the parent environment.
Supply both `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` only if the endpoint
uses Cloudflare Access. Credentials stay out of YAML and request files.
`WORKFLOW_SPECIFY` can name the installed pinned `specify` executable; otherwise
the runner uses the frozen virtual environment above.

Prepare a request JSON file:

```json
{
  "task": "Review the change for correctness and regressions",
  "acceptanceCriteria": ["The behavior described in the assignment is verified"],
  "agents": [
    {"role": "reviewer-1", "model": "first-model-id"},
    {"role": "reviewer-2", "model": "second-model-id"},
    {"role": "tester", "model": "tester-model-id"}
  ]
}
```

The candidate is the source repository's clean `HEAD`; the supplied base must be
its ancestor. Use a new output directory beneath the workspace's `worktrees/` on
each invocation. Its parent must exist. From the engine repository:

```sh
node --experimental-strip-types .github/qrspi-hosted/local-review.ts \
  /absolute/source/repo BASE_COMMIT /absolute/workspace/worktrees/review-run REQUEST_JSON
```

The result lists the candidate, status and `result.json` path. Exit 0 means all
three evaluations and actual checks passed; exit 1 means findings, failed/missing
checks or execution failure. `exhausted` is the shared result's single-cycle
non-acceptance state, not evidence of repair attempts. A settled engine alone is
not acceptance. Native sessions, commands, engine evidence and role receipts stay
in the private output directory. The entry removes its temporary worktrees and
branches on ordinary completion/failure, preserving the caller's source and HEAD.
Retained outputs are local pilot evidence, not a remote durable checkpoint or
generic crash-recovery protocol. No hosted review request is published by this entry.

For a future nonblocking launch, run the same command through callback from the
engine repo **as the final action of the turn**:

```sh
vibe-agent callback \
  'node --experimental-strip-types .github/qrspi-hosted/local-review.ts /absolute/source/repo BASE_COMMIT /absolute/workspace/worktrees/review-run REQUEST_JSON' \
  --timeout 2h
```

End the turn after launching callback; do not continue foreground work or use it
to monitor Spec Kit during the current pilot phase. For active inspection, read
the retained engine/progress/native evidence directly. Callback waits for an idle
session, then sends the exit result and output-log path. On completion, read `result.json` and the actual
findings. The callback process is a notification helper, not durable execution.

## Shared Docker/Nix runner alignment

The portable environment work is owned by `task-3vt.34.16.9`. Its implementation
is being developed separately under `runner/`; the local review entry is a
workload to integrate with it, not a competing container/bootstrap runner.

The settled direction is:

- Compare runtime installation and a minimal prepared-core image before choosing
  the performance default. Include OTel setup and flush costs in both candidates.
- Use `docker run --rm --init` locally, with private results outside the container.
  In CI, run the same core inside the provider-created job container. Agents may
  additionally use an explicitly authorized host daemon or DinD capability.
- Start useful agent work once its prerequisites are ready. Prepare heavy browser,
  Android or Docker tooling separately, with bounded look-ahead and cancellable
  waits. Spec Kit owns agent ordering; the environment supervisor owns preparation.
- Keep model IDs in Spec Kit YAML. Nix recipes install tools; role profiles decide
  which skills, commands and MCP capabilities are exposed. Installation alone does
  not grant an agent capability.

The benchmark and pilot agree on Spec Kit commit
`980b3d027f4bd7958c35f97f618d854b41320e3f` and Pi 1.5.2. The following integration
seams remain; the pilot does not yet claim container/readiness acceptance:

| Seam | Required integration |
| --- | --- |
| Runtime packaging | Include the shared source/session adapters, dependencies and review YAML in the runner image. The benchmark currently packages its own probes. |
| Executables | `WORKFLOW_SPECIFY` can select the runner-installed engine. Pi currently resolves relative to the shared adapter's npm dependency; align it with the runner installation rather than install a second toolchain. |
| Source visibility | A bind-mounted linked Git worktree can point to a common Git directory outside the mount. Use an independent clone or explicitly expose the complete Git metadata needed by role worktrees. |
| Scoped execution | The current tester command environment filters out `DOCKER_HOST` and `NIX_CONFIG`. The role/readiness bridge must supply only approved capability settings, without copying inference, storage or signing credentials. |
| Telemetry | Local role evidence has its own trace identity and file sink. Correlate it with host/container bootstrap and readiness spans; it does not currently export to the runner's collector. |
| Qualification | A successful runtime-ready or fixture check is not a completed model session or review. Test the actual review workload, failures, cancellation and evidence flush inside the shared runner after its entry contract is ready. |

The current benchmark's Python/uv bootstrap differs from the original host test
procedure. Report those toolchain versions with results; matching engine and Pi
pins alone does not establish complete environment parity. Provider adapters,
warm-store state, registry pulls and host resources also need explicit attribution.

## Pilot verification

```sh
npm run check --prefix .github/qrspi-hosted
node --experimental-strip-types --test .github/qrspi-hosted/local-review.test.ts
```

The pilot test runs actual pinned Spec Kit and Pi against synthetic inference,
with three distinct model IDs and overlapping native sessions. It verifies source
write denial, unchanged caller source, real passing/failing Node checks, rejection
when checks are missing, and create-only execution output. This is local engine
and transport evidence, not a live-provider review-quality qualification.
