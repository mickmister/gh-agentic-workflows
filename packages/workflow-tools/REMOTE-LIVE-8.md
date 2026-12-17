# Live-8: direct contextual local admission, frozen execution context

Base `f11e0678e7e3434fe84bf704c8030f0be2e8547c`. Exact commit/tree/new+aggregate binary hashes accompany final response. Source ownership this worktree only. No installs, real credential reads, inference/probes, contribution dispatch, global gh changes, operational mutations, claim resets, application edits or pushes.

## Single shared path

Removed `.github/workflows/workflow-remote-admit.yml` and the `admitActions`/launch-envelope bridge in `remote-actions.ts`. The latter remains the receiver/scoped Git credential helper; receiver workflow and secret mapping unchanged. `remote-contextual.ts` extracts the existing contextual MCP composition into one shared factory. Both `startContextualStdio` and maintained `remote-cli.ts` use it, `invoke`, `remoteServices` and `githubRemoteHost`. CLI is a projection, not a second admission engine/service: run/validate/inspect/evidence/list/describe map directly to the existing six workflow tools. No extra workflow job/background process.

Parent retires historical GitHub workflow **457185077** after exact source publication. Old Actions run IDs, immutable envelopes, records and their interpretation remain historical evidence; do not delete/rewrite them. `REMOTE-LIVE-CONTRIBUTION.md` launch instructions now point to the direct local path, not a separate workflow. Historical live-1–7 reports are not new run instructions.

## Operator config and command (parent owns live qualification/use)

From the actual attached workspace directory, using existing installed dependencies and exact reviewed runtime checkout:

```sh
# DEVFRAME_CONNECTION_JSON is the existing contextual version2 shape:
# {"version":2,"actor":"github:369155458","connection":{
#   "binding":<existing shared account binding>,
#   "storage":{"prefix":"EXACT_EXISTING_APPROVED_PREFIX/"},
#   "credential":{"kind":"gh-oauth"}}}
# Select explicit env PAT instead if desired: {"kind":"env","name":"DEVFRAME_AGENT_TOKEN"}.
# Keep existing AWS_ENDPOINT_URL_S3, AWS_DEFAULT_REGION, S3_CACHE_BUCKET,
# AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and optional AWS_SESSION_TOKEN private.
HOME=/home/vkuser node --experimental-strip-types \
  /absolute/reviewed/runtime/packages/workflow-runtime/src/remote-cli.ts \
  validate /private/intent.json
# intent.json is the SAME workflow_run input, not a launch envelope:
# {"workspace":"ACTUAL_ATTACHED_WORKSPACE","key":"AUTHORIZED_LOGICAL_KEY",
#  "workflow":"development","input":{"task":"AUTHORIZED_TASK","repos":["github-ultimate"]}}
# run uses the same input file ONLY with execution authority (none granted here).
# inspect uses {"id":"EXACT_EXISTING_EXECUTION_ID"}; never dispatches:
HOME=/home/vkuser node --experimental-strip-types \
  /absolute/reviewed/runtime/packages/workflow-runtime/src/remote-cli.ts \
  inspect /private/execution-id.json
# MCP: same reviewed remote-stdio-main.ts --account-env and same config/env.
```

`accountToken` privately calls `gh auth token --hostname github.com` only when explicitly selected. Token travels only from subprocess stdout into trusted GitHub Authorization headers, never args, receipts, errors or model/worker environments. Selected env PAT has no implicit gh fallback. Gh stderr/failed stdout is suppressed behind a fixed error. No credential installation, copying Actions secrets, token printing or global gh setup. Current gh identity/push qualification was supplied by parent; worker used fake gh executable only. Parent performs actual read-only final-entry validation with existing identity369155458, not another inference probe. Local gh credential and receiver env credential are separately selected and must authenticate the same numeric actor; foreign actors still fail `/user` matching. No token is sent to nugs; published nugs retains installed authenticated Git configuration.

## Lifecycle and authority

`remote-github.ts:api` no longer calls `connections.binding` per REST request. Binding/token/principal are captured once per canonical invocation, never shared across actors/calls. Local contextual factory authenticates attachment+Documents once per call (first call uses startup read, subsequent MCP calls refresh once). No whole Documents-commit recheck during each API operation; fixed timing diagnostics remain, now around the direct shared seams.

New intent resolution maps only requested repository aliases from captured authenticated manifest to configured repository/branch/check grants. Unselected unknown/denied repos do not cause permission preflight or source mapping failure. Principal checks numeric actor and deployment scope; source/runtime permissions are checked for the actual selected specification during authorization, with concrete GitHub status errors on actual denial. App lookup remains supported. Standing source grants are alternatives by repository/branch/check, not mutable member aliases; source arrays allow the existing policy's64 alternatives while resolved execution remains bounded by its original contract. Duplicate discovered aliases still fail.

Reconnect/run with an existing key uses the exact durable input/source/runtime/witness specification. Authorizing that record uses configured repository/branch/check grants, not current workspace aliases/membership. New Documents or roster publications do not retarget it. Changed input with same key is still conflict. Per-call attachment identity changes still require reconnect to avoid cross-workspace credential mixing; this is not an execution cancellation or manual freeze.

Account receiver bootstrap now locates the exact canonical private scope using configured account and numeric provider actor plus engagement/workspaceRef, validates the stored record/digest/witness identity and original scope, and verifies actual provider/run facts and relevant configured effect grants before CAS. It does **not** rediscover mutable workspace Documents or compare current manifest commit at startup/every active check. Original stored manifests/witnesses remain unchanged attribution. This deliberately supersedes runtime-6's whole-history freshness requirement for the account receiver; possession of a dispatch hint alone still grants no authority. Foreign scope has no canonical record; wrong actor/provider/runtime/source grants still fail. Legacy App receiver paths remain compatible.

Source heads are resolved only for new admission; after dispatch, frozen source commits are checked out. Existing Git integration handles advancing destinations/conflicts with fresh checks and independent review, rather than a blanket workflow stop. Deployment SHA dispatch/producer fences remain unchanged (a moved deployment is distinct from moved source/destination). Non-force conservative publication, complete vector review, CAS-before-send, no uncertain ACK replay, no lease takeover/reset and evidence limits/captures unchanged.

## Actual tests and diagnostic limits

`vd-disposable run node --experimental-strip-types --test packages/workflow-runtime/test/remote-{runtime,discovery,cli,captures}.test.ts packages/workflow-tools/test/remote-{github,services}.test.ts packages/workflow-runtime/test/git-submission.test.ts`: **34/34 passed, 0 skipped** (`/tmp/remote25-live8-focused.log`). Production composition uses actual published nugs/private Git, SDK conditional storage transport seam, fake gh executable and actual CLI→shared invoke/services→REST adapter. Covers credential rotation, exact fake-gh args, no secret in receipt/storage/timing, failed-gh output sanitization, explicit env selection/no fallback, one dispatch on duplicate/lost ACK, existing-handle inspect after changed roster, unrelated Documents publication, receiver no-discovery with original runtime identity, denied API403, foreign actor, selected-only mapping and binding called once. SDK MCP tool listing/context corruption tests still pass. Git tests cover moved destination integration/rechecks/review invalidation and known-unsent versus ambiguous delivery; no heavy/native suite run.

Explicit shared pnpm store/cache lint **373 files**, runtime type-aware/type checks **312 files**, passed (`/tmp/remote25-live8-check.log`). No installs. Full new/aggregate whitespace checks recorded at commit. Fake gh fixtures and private Git fixtures cleaned by vd-disposable/finally. Earlier fixture schema omissions were corrected, not skipped.

Read-only inspection of retained receiver49957716435 evidence: `engine-output.json` reports failed invoke/shell exit1; native session has35 rows,15 assistant toolUse messages and no assistant errorMessage or successful final. This confirms a diagnostic gap, **not** a520 diagnosis or evidence that context invalidation caused failure. Raw bridge cause remains unavailable; no speculative repair/restart. One source write/no commit/submission is parent-supplied observation. The one-fresh-run allowance is consumed. No additional contribution execution or inference probe authorized by this source change.

Parent: independent exact combined review, integration/immediate push, historical workflow retirement, local contextual connection configuration and receiver immutable runtime-policy repin. Preserve same account/storage/model/source/evidence bounds and historical execution. No new baseline required. Actual read-only credential/permissions qualification is parent-owned; live S3/IAM/model/native/browser/capture/delivery acceptance not established by controlled tests. Hosted review publication referencing this exact source remains parent-owned per AGENTS; no worker publication authority.
