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
3. Provide distinct R2 credentials restricted by provider policy to **separate
   authority/evidence buckets**, and verify cross-bucket access denial. The
   schema's distinct strings are not proof of IAM. Configure four env/secrets
   named by the profile (the checked-in workflow uses WORKFLOW_AUTH_ACCESS,
   WORKFLOW_AUTH_SECRET, WORKFLOW_EVIDENCE_ACCESS, WORKFLOW_EVIDENCE_SECRET).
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
6. Configure inference endpoint/key and selected-model metadata on the runner.
   Only trusted Pi invocation receives inference credentials. Native shell
   helpers and source check commands run with explicit credential-free envs.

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
