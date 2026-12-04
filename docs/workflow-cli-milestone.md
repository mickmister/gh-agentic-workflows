# Portable workflow CLI: delivered milestone and limits

This is a **bounded milestone 1**, not the complete [specification](workflow-cli-spec.md).
The existing QRSPI launchers are unchanged. No review or methodology acceptance is
inferred from these commands. Spec Kit remains the only scheduler. There is no
Devframe dependency, alternate engine, S3 definition registry, workflow dispatch,
artifact upload, keyword chooser, or CLI task delegation in this slice.

## Reproduce

Use the existing package-lock and frozen Spec Kit lock, not a new project flake:

```sh
npm ci --prefix .github/qrspi-hosted --ignore-scripts
uv sync --project .github/qrspi-spec-kit --frozen --python 3.12.16 --no-dev
cd .github/qrspi-hosted
npm run check
npm run test:workflow
npm run workflow -- --help
```

Node >=22.19, Git, and uv 0.13.7 are the existing supported bootstrap tools.
`runner/fixtures/flake.nix` and its lock pin nixpkgs, but serve the separate
benchmark toolchain; do not import the entire workspace into the Nix store to run
this CLI. Runtime tools were available; revision 2 used a pinned ad-hoc inspection shell
for missing ripgrep, recorded below.
Spec Kit is the locked third-party Python engine; all new first-party code is
TypeScript. npm audit currently reports vulnerabilities in existing dependencies;
this change does not replace or upgrade the pinned runtime.

## Scope of the supported graph

`workflow-entry.ts` reads the definition and resources using `git show` at the
request's exact 40-character commit, checks regular Git file modes, operator
workspace/repository binding and capabilities, and compiles registered capability
steps into native Spec Kit shell or Pi prompt steps. It never iterates to schedule steps itself.
The currently supported YAML profile adds `x-portable` to the Spec Kit header:

```yaml
schema_version: '1.0'
workflow: { id: author-chosen, name: Example, version: 0.1.0 }
x-portable:
  inputs: [message]
  files: [fixtures/portable/check.test.mjs]
steps:
  - id: author-chosen-check
    type: capability
    adapter: node-test
    file: fixtures/portable/check.test.mjs
```

This **narrow extension profile is not arbitrary Spec Kit YAML**. Registered adapters are `node-test`, authorized by `execute-tests`, and `pi-text`,
authorized by `pi-text`. The latter uses the pinned Pi integration and shared
`configurePi`, `pi-launch` and `verifyNative` helpers, with **no tools** granted. Inputs must match declared string
keys exactly and are written to private `inputs.json`. Declared resources must be
regular Git blobs at declared repository-relative paths (not restricted to `fixtures/`). Unknown YAML fields, step types, adapters, input keys, source
members, and request capabilities reject before execution. Two fixture graphs in
`.github/qrspi-hosted/fixtures/portable/` use the same adapter with different IDs
and step counts, without any host ID allowlist or copied launcher.

This adapter runs trusted author-supplied Node test code with a minimal environment
(PATH, private HOME and LANG); no provider/storage/inference credentials are
passed. **It is not an OS sandbox**: tests have the operator's filesystem/network
permissions. Only use trusted graph commits and resources. Public hostile workflow
execution needs container isolation and a separate authority-qualified adapter.
No source mutation, workspace-enabled Pi roles, reviewer methodology or orchestrator
selection is implemented. Graph-authored tool-less Pi text roles and bounded Spec Kit
fanout are implemented; see the revision notes below for the important execution
qualification gap.

## Configuration and example

The operator supplies an absolute checkout with the requested Git objects already
present, a bound workspace, and the capabilities authorized for that workspace.
Configuration must be trusted, not obtained from task prose or graph inputs. For
example, from the repository root, create private files under `$HOME`:

```sh
# Fill these operator-specific bindings with your actual authorized workspace.
export WORKFLOW_WORKSPACE_HANDLE=local-fixture
export WORKFLOW_WORKSPACE_REF=local-fixture-v1
export WORKFLOW_REPOSITORY_ROOT="$PWD"
export WORKFLOW_CHECKOUT="$(mktemp -d "$HOME/workflow-fixture.XXXXXX")"
mkdir -p "$WORKFLOW_CHECKOUT/fixtures/portable"
cp .github/qrspi-hosted/fixtures/portable/* "$WORKFLOW_CHECKOUT/fixtures/portable/"
git -C "$WORKFLOW_CHECKOUT" init -q
git -C "$WORKFLOW_CHECKOUT" add fixtures
git -C "$WORKFLOW_CHECKOUT" -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm 'Private fixture source'
export WORKFLOW_COMMIT="$(git -C "$WORKFLOW_CHECKOUT" rev-parse HEAD)"
```

The private fixture repository includes only the copied fixture files.
The assigned source repository is never committed by these commands. For candidate testing, `test:workflow` creates a private disposable Git
repository, commits only fixture resources, and uses the resulting **actual** SHA
without committing the assignment worktree. It does not pretend untracked files
are contained in HEAD.

```sh
node --input-type=module <<'JS'
import { writeFileSync } from 'node:fs';
const e = process.env;
writeFileSync(`${e.HOME}/workflow-config.json`, JSON.stringify({
  repository: 'mickmister/gh-agentic-workflows', checkout: e.WORKFLOW_CHECKOUT,
  workspace: {handle:e.WORKFLOW_WORKSPACE_HANDLE,ref:e.WORKFLOW_WORKSPACE_REF},
  capabilities:['execute-tests']
}), {mode:0o600});
writeFileSync(`${e.HOME}/workflow-request.json`, JSON.stringify({
  schemaVersion:1,requestId:'portable-fixture-1',mode:'workflow',
  workflow:{repository:'mickmister/gh-agentic-workflows',commit:e.WORKFLOW_COMMIT,
    path:'fixtures/portable/one.yml'},
  inputs:{message:'portable'},
  workspace:{handle:e.WORKFLOW_WORKSPACE_HANDLE,ref:e.WORKFLOW_WORKSPACE_REF},
  sources:[],policy:{capabilities:['execute-tests'],timeoutSeconds:30}
}), {mode:0o600});
JS
```

```sh
cd "$WORKFLOW_REPOSITORY_ROOT/.github/qrspi-hosted"
npm run workflow -- validate --request "$HOME/workflow-request.json" --config "$HOME/workflow-config.json" --json
npm run workflow -- run --request "$HOME/workflow-request.json" --config "$HOME/workflow-config.json" --runtime local --state-dir "$HOME/workflow-state" --wait --json
# Use returned runId:
npm run workflow -- inspect RUN_ID --state-dir "$HOME/workflow-state" --json
npm run workflow -- status RUN_ID --state-dir "$HOME/workflow-state" --json
```

Use the direct Node entry rather than `npm run` when stdout must contain **only**
one JSON value; npm prints its own script banner. Errors return a versioned JSON
error and nonzero exit. Help is human-readable. `run` requires `local --wait` and
runs in the foreground: **prompt asynchronous Docker/Actions handles are not yet
implemented**. This exception to the target spec is explicit, not a claimed parity
transport. Successful exit means command-graph completion, never approval.

## Durable API and recovery

`workflow-contract.ts` exports strict validation, canonical hashing and exact engine
identity. `workflow-run.ts` exports a provider-neutral `Runs` API. Identity includes
the complete effective request, runtime and pinned engine. Request ID reuse with
any differing input is a conflict. Stable IDs deliberately fence the whole private
state directory; use a separate directory for a separate authority scope.

The API uses exclusive per-run lock files and atomic synced record replacement.
Intent is persisted before launch. Any exception after entering provider launch
is conservatively `uncertain`. An identical retry returns the record without
launching again. Status reconciliation is a separate provider operation correlated
by stable run ID; the local CLI has no automatic uncertain recovery. A crash while
holding a lock requires read-only inspection and operator investigation before
stale lock removal, **not** automatic TTL replay. Caller wait timeout leaves the
provider active. Cancel records the request first, then asks the adapter to settle;
only adapter-confirmed settlement may become canceled. These wait/cancel/provider
edge contracts are deterministic fake-provider tests, not Docker/Actions evidence.
The CLI intentionally rejects wait/cancel rather than advertising a background
local service which does not exist. Never manually redispatch an uncertain run to
obtain a passing verdict.

Records/evidence reside in the explicit absolute private state directory, not in a
disposable container or Actions artifact. Status/inspect are read-only and never
replay. Interrupted nonterminal records are presented as uncertain. Inspect
currently returns the complete compact request, engine/check result, timestamps,
output/history locations and explicit cleanup/coverage limits; do not put secrets
in inputs. Native engine JSON/output and `.specify/workflows/runs` remain private.
Output is bounded to 2 MB; overflow fails and is explicitly marked truncated.
Timeout kills only the owned process group. Engine close and kill request are
recorded; descendant settlement is **not** claimed verified. No daemon prune or
unrelated process cleanup is performed.

## Evidence and remaining required work

Implementation checks (updated in revision 3): TypeScript check; twelve focused regression tests, including
**real frozen Spec Kit execution of both graphs** through the same Node CLI,
exact Git object reads despite dirty graph files, actual command assertions,
native history completion, credential environment separation, duplicate fencing,
unknown fields/capabilities/recipes, uncertain dispatch, cancel and wait timeout.
Revision 3 additionally executes both Pi graphs against synthetic local inference and
inspects their real native sessions. This is not live-provider, Docker/Actions or
signed-cache qualification; costs and Pi spans are not qualified.
Tests inspect the actual persisted native history rather than only a green CLI.

Remaining: live Pi-text graph execution and native session
inspection; workspace-enabled role and methodology-owned acceptance adapters; Docker `--rm`/owned
cleanup qualification; pinned shared image/package provenance; real Actions dispatch,
private remote evidence and correlation reconciliation; authorized task chooser and
selection record; asynchronous launch and provider CLI wait/cancel; recipe resolution,
platform/cache hit/miss/change/signature/access/error tests. `nixRecipeId` always
rejects as unsupported, never silently ignores or classifies failures as misses.
No provider invocation or required independent review approval is claimed here.

Revision 2 full suite: 173 tests, 167 passed, six skipped, zero failures.
Skipped coverage includes external publication/parser fixtures and gated native Nix
checks; those are not claimed as executed qualification.

## Revision 2: graph-authored text roles and repairs

`text-one.yml`, `text-team.yml` and `text.md` demonstrate graph-authored roles and
pinned prompts using the same registered `pi-text` adapter. The second graph needs
only YAML/prompts and a JSON string `roles` input, for example
`["skeptic","writer","editor"]`; there are no host role/graph-ID changes.
Spec Kit schedules bounded fanout (1–4 concurrency, 1–16 role items). Items may be a
literal list or the exact expression `{{ inputs.roles | from_json }}` (any declared
input key, not arbitrary expressions). `role: '{{ item }}'` binds each role.
Prompts may reference declared inputs with native Spec Kit expressions.

For execution, supply INFERENCE_BASE_URL, INFERENCE_API_KEY and WORKFLOW_MODEL
(or QRSPI_MODEL); optional CF Access credentials must be supplied as a pair.
Only Pi receives inference credentials. Pi has no builtin, MCP, workspace or
delegation tools. Private `pi-sessions/UUID` directories retain identity, JSONL and
bounded process output; native assistant completion is verified using the shared
helper, **not methodology acceptance**. This is a deliberately narrower reusable
capability than source-editing roles; it does not reuse methodology-specific role
allowlists. Commands remain trusted code, not a security sandbox.

Revision 2 validated both text graphs without execution. Revision 3 now executes
both through the common pinned-source CLI using synthetic inference, as described
below. Live-provider qualification remains separate and unavailable.

Identity fields now require strings before pattern checks. Run IDs validate before
any directory/lock creation. Wait deadlines bound provider status observation,
not execution: the optional observation AbortSignal releases the lock and discards
late results, including a provider promise that never settles. No cancel or launch
is used to implement caller timeout. Foreground SIGINT/SIGTERM signal the owned
process group, await engine close, persist interruption in `engine-output.json`,
settle the record as canceled and release its lock. Regression tests interrupt an
actually running quiet check with each signal, confirm it is absent or exited
(zombie) on Linux, and verify duplicate requests do not replay. General descendant
settlement remains an explicit coverage limit, not inferred from these fixtures.

Setup reused Node 22.23.4, npm package-lock with `npm ci --ignore-scripts`, uv
0.13.7 and frozen Python 3.12.16 Spec Kit. Missing ripgrep was immediately provisioned
for inspection using the existing repository nixpkgs pin:

```sh
nix shell github:NixOS/nixpkgs/b6018f87da91d19d0ab4cf979885689b469cdd41#ripgrep --command rg PATTERN PATH
```

This scoped inspection shell was temporary, not a runtime dependency or a project
flake migration. Child-shell PATH does not persist. No recipe/cache or hosted
acceptance is inferred from it. Checks this revision: TypeScript, 10 focused tests,
full suite (173 total, 167 pass, six skip), and CLI help. Six skipped external/Nix
checks and existing npm audit findings remain unqualified. No independent reviewer
or tester approval is claimed by this implementation report.


## Revision 3: permanent native Pi CLI regressions

The common CLI regression now launches both Git-pinned text fixtures with the real
locked Spec Kit and Pi runtimes against a deterministic local SSE inference server.
It inspects four successful private native sessions: analyst, skeptic, writer and
arbitrary-author-role. Assertions cover distinct session identities, normally
completed native assistant messages, Spec Kit completion histories and retained
native-verification receipts, selected model, rendered caller inputs and fanout
roles, pinned prompt reads despite dirty files, and empty inference tool surfaces.
During quiet inference it inspects actual adapter/launcher/native process environments
via Linux /proc: host GitHub/AWS credentials and workspace tool socket/token are
absent. These are synthetic model responses, not a live inference-provider verdict,
methodology acceptance, or a security sandbox claim.

Additional launches exercise abnormal native completion (length), output overflow
(explicit truncated output), and SIGINT/SIGTERM during actual quiet inference.
They assert failure/cancellation, retained evidence/timing, released locks, and
identical-request replay fencing with unchanged inference/session counts. Interrupted
sessions may have no final assistant event or output.json; they are not asserted to
have completed native verification. Disposable private evidence is inspected in the
test before cleanup, not published as an artifact or durable external archive.

The first new interruption regression exposed a real cleanup gap: Spec Kit capture
starts Pi hooks in separate sessions, beyond the engine's process group. The entry
now settles identified run-owned hook groups after engine close. Before signaling,
it verifies the live hook command, private HOME and process-group leadership from
/proc against the private session identity; escalation rechecks Linux start time
to avoid signaling a reused PID. Tests verify settlement (absent or zombie) of the
observed hook, pi-launch and native Pi descendants for both signals. This is bounded
fixture qualification; general descendantSettlementVerified remains false. There
is no shared-daemon prune, global process scan, or unrelated group cleanup.

Runs.wait also checks recorded transport before its terminal fast path, including
zero-timeout calls. Regressions cover active, completed, failed and canceled records
with a mismatched provider; none may observe or cancel through that provider.

Setup this revision reused installed Node 22.23.4 and uv 0.13.7 with npm ci
--ignore-scripts --no-audit --no-fund and frozen Spec Kit Python 3.12.16. No tool was
missing and no Nix shell or source setup change was needed. No Nix recipe/cache,
container, Actions, live-provider or independent approval claim is made.

Revision 3 checks: TypeScript passed; all 12 focused tests passed; full runtime
suite passed (175 total, 169 passed, six skipped). Full-suite tool output was
truncated, so it is not presented as a complete transcript; the focused 12-test
output was retained without truncation. Six skips still include external
publication/parser/intake and gated native Nix qualification. CLI help and
Git diff whitespace checks passed. No independent role's approval is claimed.


## Native Pi configuration slice

`pi-native` is an opt-in extension of the **same common entry**, not an execution
backend or a new scheduler. `pi-text` is unchanged. A capability step uses
`role`, `file` (prompt), `cwd` (`.` for repository-root snapshot), `config`
(native settings JSON), and optional `mcp` (native MCP JSON). Declare every
resource in `x-portable.files`; files are exact regular Git blobs, never dirty
checkout reads. Fanout/labels remain graph-authored. The compiled YAML uses only
Spec Kit's real `prompt`, `integration: pi`, capture and timeout fields. The
`@native:<step>:<role>` header is private shared-hook metadata, **not a Pi or
Spec Kit YAML field**. Actual locked-engine tests cover that invocation contract.

See `fixtures/native/alpha/` and `beta/` for two environments. Their example
resource paths are `agents/alpha/...` and `agents/beta/...` in an authored source;
the regression test copies these reusable fixtures into a private Git repository.
The MCP example listens at localhost:8765; tests substitute an ephemeral local
endpoint **before** creating the fixture commit and operator digest.

The settings reference accepts the native `skills` and `defaultTools` fields.
Skills are explicit `SKILL.md` paths relative to the selected settings file;
Pi itself parses frontmatter and advertises/loads skills. Other settings and
executable project packages/extensions are deliberately unsupported, not ignored.
The shared launcher uses native `--skill`, `--tools`, built-in MCP/codemode/search
extensions and an isolated agent-directory `mcp.json`, rather than a custom SDK
executor. No role-ID edits are needed to add another graph/environment.

Trusted operator configuration additionally supplies:

```json
{
  "native": {
    "tools": ["read", "codemode", "tool_search", "mcp__catalog__lookup"],
    "mcpDigests": ["SHA256_OF_CANONICAL_NATIVE_MCP_JSON"]
  }
}
```

Compute MCP approval with `digest(JSON.parse(text))` from `workflow-contract.ts`;
this is SHA256 of canonical JSON, not a raw-file checksum. The request must also
carry `pi-native` in capabilities and the binding must authorize it. Editable
settings cannot exceed the operator tool list or select an unapproved MCP config.
Only HTTP MCP is supported here; stdio, executable interpolation, OAuth setup,
remote secret provisioning and arbitrary native settings remain future work.
Native `${ENV_NAME}` header references remain references, not embedded secrets;
this slice forwards only the existing inference/Access credentials, **not** host
publishing/storage credentials or an arbitrary MCP-secret environment. Approve
only trusted MCP endpoints; a server is executable remote authority, not an OS
sandbox. Never point a server header at inference credentials without separately
authorizing that disclosure. Digest approval is configuration authority, not
methodology acceptance.

Each invocation gets its own HOME, agentDir, selected-source snapshot, MCP state,
models file and transcript. It may use snapshot-root cwd, not an artificial role
directory. Only declared source resources are present; this is not a full checkout
or an editing adapter. Reads are realpath-contained in that snapshot, including
nested codemode reads. Shell/edit/write and worker delegation tools are absent.
Native MCP filtering uses an explicit MCP allowlist even when no server tool is
selected, so codemode/search cannot recover unselected tools. A trusted extension
also enforces exact tool names at actual call time (including nested calls).
`codemode`/`deferred` exposure means callable, **not denied**. Evidence separates
exposure, active declaration and operator authorization.

Ancestor context/skills, inherited user configuration and project execution are
explicitly disabled (`--no-context-files`, `--no-skills`, `--no-extensions`,
`--no-approve`); explicit skills and built-ins still load under Pi 1.5.2. `.pi`
resource paths reject: Pi reads project sessionDir even before trust. Declared
resources also cannot use the host-owned top-level namespaces `.specify`,
`inputs.json`, `native-config.json`, `workflow.yml`, `pi`, `pi-entry`,
`pi-sessions`, or `engine-output.json`, either as a file or a directory prefix.
Preparation rejects these names before state creation or execution writes, for
all adapters; repository-root `settings.json` and `SKILL.md` remain supported. This slice
cannot safely advertise arbitrary project initialization/trust as implemented.
Private `native-resources.json`, `effective-tools.json`, `tool-audit.jsonl`,
`native-policy.json` and identity/session files record actual loaded skills,
context, tool exposure/calls, selected resource digests and source pin.

Reproduce setup with the commands above, then run:

```sh
cd .github/qrspi-hosted
npm run check
npx tsx --test workflow-native.test.ts workflow-cli.test.ts
```

Tests run locked Spec Kit/Pi with deterministic synthetic inference, full skill
reads, allowed nested MCP calls, forbidden direct/codemode/search attempts,
source pinning despite dirty prompts, two distinct tool/skill selections,
isolated sessions, ancestor suppression and owned cancellation cleanup. They are
not live inference, browser, hosted delivery or fresh-runner qualification. The
existing browser `/3` evaluator denominator is a cross-repository follow-up, not
changed here. Broader transports, recipe resolution, source lifecycle and Git
pre-review publication/merged-only cleanup remain bounded follow-ups. Worker
source changes do not alter the trusted host currently running this task or
supply the required independent reviewer/tester approvals.

### Recovery and revision provenance (new development process)

This change imports only the retained 19-file native-configuration delta from
`d0e50eeef4b494914191a5feb311961d6f3a2762` to
`bc4b624e4d5c8f19423e636de694a1cd51117fef`. The recovery ref
`refs/heads/recovery/native-config-46712197277` was fetched directly from
`https://github.com/mickmister/gh-agentic-workflows.git`; `FETCH_HEAD` matched that
exact candidate. The binary delta passed `git apply --check` and applied cleanly
onto repaired base `4d98cd89c0adf158376619fc8d2fb7a07832bbeb`, without moving HEAD,
committing, replaying old inference or importing an archive. Stability-repair
source and the existing pinned engine configuration remain intact. No approval
from the old run is inherited.

The new revision fixes two rejected boundary cases: native invocation step IDs
now use the same relative-path validation as preparation, including dots, and
explicit skill selection checks the `SKILL.md` basename, including repository-root
`SKILL.md`. The permanent alpha/beta fixtures are unchanged. A third disposable
Git-authored variant derived from alpha puts settings and skill at repository
root and uses `team.v1` / `inspect.v1`. It executes through the public CLI and real
locked Spec Kit/Pi with synthetic inference; assertions require actual loaded
root skill contents, authorized direct/nested MCP execution, forbidden tool
denial, source provenance and isolated sessions, not merely preparation success.

Implementer checks on this revision: `npm ci --ignore-scripts --no-audit --no-fund`
and frozen `uv sync --python 3.12.16 --no-dev` succeeded with the existing locks;
Node 22.23.4 and uv 0.13.7 were already available. TypeScript passed. The focused
native tests passed (2/2). Full serial runtime suite with `QRSPI_INTEGRATION=1`
passed: 190 total, 184 passed, six skipped, zero failed. This includes capture
stability, common CLI/tool-less Pi and delivery regressions. Four skips require
the external production review CLI; two are opt-in Nix qualification tests.
`GITHUB_ULTIMATE_ROOT` was not provisioned for this run. `git diff --check` passed.
These are implementer checks, not the independent tester's declared verification
or three source-review approvals, and not hosted PR-delivery evidence.

No reusable setup declaration changed. The missing inspection utility `rg` was
used in a task-local `nix shell` pinned to the existing fixture's Nixpkgs commit
`b6018f87da91d19d0ab4cf979885689b469cdd41#ripgrep`; this did not change the parent
PATH or claim to persist a project toolchain dependency. No project flake was
needed for the existing pinned npm/uv test setup. Test logs and temporary fixture
repositories stayed under private HOME; raw execution evidence is not published.
The parent must obtain new exact-candidate reviews/tests and handle any authorized
review publication and pull-request delivery; no merge authorization is added.


### Cycle 2: resource collision preflight

This revision starts from retained candidate
`6748526eed2919f144744cbae0fc4c3ef125305b`; it does not fetch or reapply the
recovery delta. The original/recovered/repaired-base provenance above remains
unchanged. Reviewer 2 identified that root-selected resources could collide with
host runtime artifacts. Preparation now rejects the eight reserved top-level
namespaces documented above, including descendant paths, rather than failing
later with `EEXIST` or overwriting host output. No graph/role allowlist is added.

A disposable Git fixture covers all eight exact names and their directory-prefix
variants as native settings selections. Each of the 16 cases requires the exact
preflight error from preparation and from both common CLI `validate` and `run`,
and asserts no state directory was created. Existing pinned-engine alpha/beta
and root-settings/root-skill/dotted-ID execution tests remain unchanged.

Cycle-2 implementer setup reproduced `npm ci --ignore-scripts --no-audit --no-fund`
and frozen uv setup with Python 3.12.16 using the existing locks, Node 22.23.4 and
uv 0.13.7. TypeScript and all three focused native tests passed. The complete
serial suite (`QRSPI_INTEGRATION=1 node --experimental-strip-types --test
--test-concurrency=1 *.test.ts`) passed: 191 tests, 185 passed, six skipped, zero
failed. Capture-stability, tool-less Pi/common CLI, and PR-delivery regressions
ran in that suite. The complete log is retained under private HOME; its skip and
failure summary was separately inspected (tool output of the full log was
truncated). Four production review-CLI tests skipped because
`GITHUB_ULTIMATE_ROOT` was not provisioned in this implementer cycle; two Nix
qualification tests remain opt-in. Prior tester results do not qualify this new
candidate. No setup declaration changed; the same task-local pinned ripgrep shell
was used for inspection only. New exact-candidate independent reviews/tests and
parent-owned review publication/deferred analysis/PR delivery remain outstanding;
no approval or merge authorization is claimed.
