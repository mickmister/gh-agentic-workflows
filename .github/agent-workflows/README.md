# Local agent workflows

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

Use the current Linux environment; Docker is not required. This is cooperative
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

For nonblocking use, run the same command through callback from the engine repo:

```sh
vibe-agent callback \
  'node --experimental-strip-types .github/qrspi-hosted/local-review.ts /absolute/source/repo BASE_COMMIT /absolute/workspace/worktrees/review-run REQUEST_JSON' \
  --timeout 2h
```

The parent can finish its turn. Callback waits for an idle session, then sends the
exit result and output-log path. On completion, read `result.json` and the actual
findings. The callback process is a notification helper, not durable execution.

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
