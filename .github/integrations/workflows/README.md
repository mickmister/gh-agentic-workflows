# Neutral development execution

This is a concrete Node service + GitHub dispatcher + Actions runner. Spec Kit
owns both bounded loops and child invocation scheduling. The production path is
`main.ts serve` -> canonical `workflow_run` -> GitHub App USER workflow_dispatch
-> `workflow-dogfood.yml` -> `main.ts run` -> `runDevelopment` -> pinned Spec Kit
`agent-workflows/development/workflow.yml`. `main.ts retain` only uploads private
observations; it cannot launch workers, alter execution status or publish source.

## Operator setup (not performed by source installation)

1. Fill `config/workflow-actions.example.json` with the exact runtime/deployment
   commit, App/installation IDs, numeric workspace members, allowed UI origin,
   **exact** source repository + destination branch + each permitted effect and
   credential-free check argv. Only the single-source development deployment is
   supported. Caller args cannot widen it. Runtime/deployment must be co-pinned.
2. Store this same JSON as the operator-owned GitHub Actions variable
   `WORKFLOW_PROFILE_JSON` and as a private service-host file. Runtime dispatch
   branch must point to the exact configured commit. GitHub requires a branch/tag
   for workflow_dispatch; the service checks the branch's SHA and the runner
   rejects movement rather than silently executing a different revision.
3. For **version 2** (the checked-in example), use the existing R2 bucket and
   existing `S3_CACHE_ACCESS_KEY_ID` / `S3_CACHE_SECRET_ACCESS_KEY` secrets. These
   exact names are the profile's `storage.accessKey` / `storage.secretKey`
   references, not credential values. Fill `accountId`, exact account endpoint,
   existing bucket, and **disjoint** authority/evidence prefixes within that
   bucket. `S3_CACHE_PREFIX` is not automatically appended: choose full prefixes
   explicitly, isolated from cache objects and other deployments. Do not put
   credentials in the JSON variable. The trusted host derives short-lived,
   prefix-restricted credentials; TTL must cover the full execution budget,
   including its retention reserve (maximum 3600 seconds). Qualification must
   establish provider-enforced scope, conditional writes and expiry, not merely
   different prefix strings. Existing cache credentials must authorize that
   bucket/account; their presence alone is not proof. No new permanent bucket,
   IAM policy or secret is required.

   **Explicit legacy version 1 only:** keep separate provider-restricted
   authority/evidence buckets and four restricted bindings
   `WORKFLOW_AUTH_ACCESS`, `WORKFLOW_AUTH_SECRET`, `WORKFLOW_EVIDENCE_ACCESS`,
   `WORKFLOW_EVIDENCE_SECRET`; verify cross-bucket denial. The workflow still
   injects these for v1, but never substitutes parent cache credentials for them.
   Other credential-reference names require an explicit workflow step binding.
   Storage credentials are step-local to trusted preflight/runtime/retention,
   not checkout, dependency installation, source-token targeting, native helpers,
   workers or source checks. The service host needs the same selected bindings.
4. On an existing trusted Node host, install the pinned pnpm closure; use the same
   profile and credentials. Run:

   ```sh
   WORKFLOW_PROFILE=/private/workflow-actions.json node --experimental-strip-types .github/integrations/workflows/main.ts serve
   ```

   The server binds **127.0.0.1 only**. Existing operator-managed HTTPS reverse
   proxy must forward `/v1/workflow`, preserve Authorization/Origin, enforce
   request/rate limits and never log bearer credentials. No proxy/infrastructure
   is provisioned here. Do not expose cleartext publicly.
5. Configure existing App contents-write source installation token minting through
   `AGENT_APP_ID` / `AGENT_APP_PRIVATE_KEY` in Actions. Scope is restricted to the
   one configured source repository. This token is **not** launch identity.
   App USER tokens reauthenticate `/user`, installation App ID/Actions grant,
   runtime/source repository inclusion and collaborator write/maintain/admin
   roles at the HTTP service boundary. USER token is never retained in admission
   or passed to agent/model/tool/check arguments.
6. Configure `INFERENCE_BASE_URL`, `INFERENCE_API_KEY`, and any required
   `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` runner secrets. Set profile
   `model` and the `WORKFLOW_MODEL_METADATA` Actions variable for that configured
   model. Only trusted Pi invocation receives inference credentials. Native shell
   helpers and source check commands run with explicit credential-free envs.

## Executable setup and read-only preflight

Run from a trusted checkout of the **reviewed runtime commit**, with Node 22.23.4
and pnpm 12.18.0 (the root `packageManager` pin). No published workflow npm CLI is
required. Copy the example to `config/workflow-actions.json` and edit operator
metadata; do not commit the filled private deployment file. Runtime path is
`.github/workflows/workflow-dogfood.yml`; definition path remains
`agent-workflows/development/workflow.yml`. Pin both to the same full reviewed
commit, not a worktree path, branch name or placeholder. Fetch that Git object
before checking resources. After this correction merges, pin the reviewed
**merged** runtime commit containing it, not the earlier baseline.

```sh
pnpm install --frozen-lockfile --ignore-scripts
cp config/workflow-actions.example.json config/workflow-actions.json
# Edit metadata; load existing parent bindings into the trusted shell without printing them.
node --experimental-strip-types .github/integrations/workflows/preflight.ts setup config/workflow-actions.json
# Optional: GITHUB_TOKEN is a read-only operator metadata token, NOT launch identity.
node --experimental-strip-types .github/integrations/workflows/preflight.ts setup config/workflow-actions.json --github
```

The CLI emits one bounded JSON report and exits 1 on refusal. `ok: true` means
only the requested checks passed; `qualification` is always `not-qualified`.
It validates canonical Actions/profile/storage rules, configured credential
references and presence, exact local pinned Git blobs, and graph resource
allowlist coverage. `profileDigest` is the canonical digest shared with runtime
admission. No secret values, derived credentials or provider response bodies are
printed. `--github` performs GET-only runtime branch/current SHA, active workflow
path and source branch checks using the existing GitHub API interface; it does
not mint an App token. These are **operator metadata** checks, not App USER
identity, installation permission, storage provider verification or acceptance.
The workflow runs `preflight.ts runner "$WORKFLOW_PROFILE" --github` before
source-token minting. Runner mode deliberately does not query the source repository
with the runtime-scoped `GITHUB_TOKEN`; source branch metadata is checked only in
setup mode with the operator token. Runner mode also checks member, execution handle, exact
profile/repository/SHA/ref/job/run/attempt tuple and provider run actor/SHA/event.
The runtime independently verifies retained launch identity and exact tuple;
preflight cannot bypass or replace it. No records are read/written by preflight.

After parent/operator review, publish the same validated JSON through the existing
repository variable interface (an operator write, **not** preflight):

```sh
gh variable set WORKFLOW_PROFILE_JSON --repo OWNER/RUNTIME --body "$(< config/workflow-actions.json)"
```

Copy those exact bytes to the service host's private profile file, load the same
storage bindings there, and start `main.ts serve` as above. Keep profile changes
coordinated: the retained policy digest rejects service/runner drift. The runtime
branch must exist at the configured SHA and the workflow must be available to
GitHub Actions, including default-branch workflow availability. Source destination
branch must already exist; grant the App contents-write only for the configured
repository. Check argv must execute on that source checkout with no inherited
credentials and all prerequisites available on the runner.

### Remaining deployment inputs and first acceptance

Source installation/preflight does **not** supply: real account/bucket/prefix
metadata and existing parent bindings on the service host; reviewed merged SHA
and dispatch branch; App/installation IDs and repository grants; numeric allowed
user IDs/origins; exact source repository/branch/check command; model metadata;
trusted HTTPS service host/proxy; or consumer access to a valid GitHub App **USER**
`ghu_` token. Operator metadata/PAT or installation tokens cannot substitute for
that USER token. The service rechecks membership, installation App ID, Actions
write grant, runtime/source repository inclusion, and collaborator
write/maintain/admin roles before admission. Keep these checks intact.

The parent/operator owns publishing configuration, connecting the HTTPS consumer,
and the later first real bounded `workflow_run`. Do not manually dispatch Actions
to bypass admission: a retained execution handle and matching launch are required.
Inspect that actual run's native final checkpoint, independent implementer/reviewer
sessions, candidate-bound checks and remote delivery, then private `retain`
observations. Keep raw native sessions/telemetry in private storage, never Actions
artifacts. Local dummy-environment success and prior provider qualification are
not live App-to-Actions acceptance; failed or uncertain transport never authorizes
replay with a fresh key.

`POST /v1/workflow` requires `Authorization: Bearer ghu_...` and JSON:

```json
{"tool":"workflow_run","installationId":1,"workspace":"example-workspace","input":{"workspace":"example-workspace","key":"task-unique","workflow":"development","input":{"task":"bounded change","repos":["project"]}}}
```

Canonical definitions validate operation input; no copied six-tool schemas. A
transport denial/ambiguity is not permission to use another key. Retry the same
actor/workspace/key; retained authored intent lookup precedes source ref
resolution. `workflowServiceClient` is a concrete HTTPS caller factory for the
consumer's trusted token accessor; consumer production activation is a separate
sequential implementation step.

## Acceptance/effects

Host mechanics freezes actual Git commits and executes profile checks. Reviewer
turns are independent of implementer and continue their real native session on
correction/integration. Host reads retained invocation completion/candidate and
explicit verdict, not a worker-supplied `approved` boolean. Native graph integrates
changed destination before check/re-review. Every changed candidate loses previous
check/approval. Push is ordinary non-force to the configured branch only.

Before push, original execution effect key + candidate + base are CAS-retained.
Lost push ACK performs only `ls-remote` reconciliation; an unresolved effect is
never automatically pushed again. Known remote delivery is attached to the
primary receipt result before local/report/finalization operations and survives
late cancellation. A failed native run can therefore have a factual delivered
result without a `completed` state. Do not erase it or retry publication.

The production adapter inspects Spec Kit final output/checkpoint, child scopes,
actual retained independent Pi session prefixes, candidate-bound check/review and
remote-verified delivery journal. It does not consume workflow-host callback
booleans. Private evidence includes native checkpoint/logs and session transcripts;
never upload raw evidence to Actions artifacts. `retain` failure does not erase
known delivery. Actual R2 access-scope and deployed HTTPS consumer acceptance
remain operator setup qualifications, not loopback test claims.

## Deterministic qualification

```sh
env -i PATH="$PATH" HOME=/tmp WORKFLOW_SPINE_EVIDENCE=/private/evidence node --experimental-strip-types --test packages/workflow-runtime/test/development-spine.test.ts
```

This uses actual pinned Spec Kit/Pi, a loopback model, disposable local Git remote,
and fake GitHub API. It never dispatches real Actions or calls paid inference.
