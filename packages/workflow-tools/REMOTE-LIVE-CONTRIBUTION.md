# PAT-backed Actions contribution — deployment handoff

## Ancestry and ownership

This deployment branch merges exact approved runtime-6 `88b4ae1d4615610aebc2934ad5dd38b12a53c5c4` into deployed default `8273f9f5e28be2a40fa62e4795169c1743cae711`. The merge was clean. Default-only PAT service changes are preserved. No github-ultimate source is edited or locally pre-solved here. Parent owns publication, operational variables, registration and dispatch after independent integrated review.

## Entry and secret mapping

`workflow-remote-admit.yml` runs `remote-actions.ts admit`; `workflow-remote.yml` runs `remote-actions.ts receive`. Both use the same `vars.REMOTE_RECEIVER_JSON` v3 account policy and same canonical private S3 layout. Existing secrets explicitly map:

| Existing secret | Reviewed environment |
| --- | --- |
| AGENT_GITHUB_PAT | DEVFRAME_AGENT_TOKEN |
| NUGS_STORAGE_URL | NUGS_STORAGE_URL |
| S3_CACHE_URL / REGION / BUCKET | AWS_ENDPOINT_URL_S3 / AWS_DEFAULT_REGION / S3_CACHE_BUCKET |
| S3_CACHE_ACCESS_KEY_ID / SECRET_ACCESS_KEY | AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY |
| INFERENCE_BASE_URL / INFERENCE_API_KEY | INFERENCE_BASE_URL / INFERENCE_API_KEY (receiver only; preserves existing workflow-dogfood.yml mapping) |
| CF_ACCESS_CLIENT_ID / SECRET | CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET (receiver only) |

No new secret names or App credentials required on account path. The assignment abbreviates inference as BASE_URL/KEY; inspected existing `workflow-dogfood.yml:56-57` uses the actual `INFERENCE_API_KEY` secret, which this receiver preserves rather than inventing an `INFERENCE_KEY` secret. Historical App bootstrap source remains available, but this deployed entry deliberately requires account v3. S3 uses HTTPS and path-style addressing, conditional first create and ETag CAS, maxAttempts=1; the existing S3_CACHE_PATH_STYLE must be true for this adapter (not a selectable fallback). Prefix is non-secret trusted policy: parent must use the intended existing S3_CACHE_PREFIX convention, never guess a different namespace during reconciliation.

`stageActionsHome` writes a private conventional HOME/.gitconfig containing a scoped credential helper **without token bytes**, plus published nugs 0.1.8 strict `{workspace_stores:{actions:{remote,engagement}}}` config. Only credential-free GitHub HTTPS storage is allowed. The helper matches protocol/host/repository path exactly and reads selected env PAT at invocation. Discovery explicitly preserves just PATH/HOME and the two helper environment selectors; nugs removes GIT_* overrides. No init/create/select/repair or Actions attachment registry occurs. Receiver/provider validation still requires numeric PAT user **369155458**, required current roles and exact receiving-run facts before claim/source effects.

## Sample non-secret policy

Replace `REVIEWED_COMMIT` and the actual configured model with independently reviewed values. This sample is derived from the actual root manifest, not an invented workspace. The standing shared policy has no workspace/default engagement/ref/target. All three authenticated manifest repositories require recognition; only github-ultimate is selected for this contribution.

```json
{"version":3,"connection":{"binding":{
  "accountScope":"agent-contributions","members":["369155458"],
  "deployment":{"repository":"mickmister/gh-agentic-workflows","branch":"vk/46e5-vd-multi-instanc","workflow":".github/workflows/workflow-remote.yml","catalog":"agent-workflows/remote-catalog.json"},
  "runtime":{"repository":"mickmister/gh-agentic-workflows","commit":"REVIEWED_COMMIT","path":"package.json"},
  "workflows":["development"],
  "sources":[
    {"member":"gh-agentic-workflows","repository":"mickmister/gh-agentic-workflows","branch":"vk/46e5-vd-multi-instanc"},
    {"member":"github-ultimate","repository":"mickmister/github-ultimate","branch":"vk/46e5-vd-multi-instanc"},
    {"member":"workspace-nuggets","repository":"mickmister/workspace-nuggets","branch":"vk/46e5-vd-multi-instanc"}],
  "execution":{"model":"ACTUAL_CONFIGURED_MODEL","timeoutSeconds":18000,"sources":[
    {"member":"gh-agentic-workflows","repository":"mickmister/gh-agentic-workflows","branch":"vk/46e5-vd-multi-instanc","check":["false"]},
    {"member":"github-ultimate","repository":"mickmister/github-ultimate","branch":"vk/46e5-vd-multi-instanc","check":["devframe:github-ultimate-form"]},
    {"member":"workspace-nuggets","repository":"mickmister/workspace-nuggets","branch":"vk/46e5-vd-multi-instanc","check":["false"]}]}},
  "storage":{"prefix":"EXACT_APPROVED_PREFIX/"},"credential":{"kind":"env","name":"DEVFRAME_AGENT_TOKEN"}}}
```

No executable commands come from the launch envelope. The two native graph check shells explicitly allow 3600 seconds (published Spec Kit otherwise defaults to 300), while individual preparation/check subprocesses are bounded to 600 seconds and the admitted parent deadline remains authoritative. The marker check is interpreted only by the independently pinned trusted runtime; workers receive scoped Git/read/edit tools, not shell, PAT or AWS credentials. Runtime dependency install remains frozen pnpm; Spec Kit uses frozen uv. Source preparation runs one frozen workspace pnpm install with scripts disabled, then an explicit published native-sidecar rebuild allowlist (@ast-grep/cli, @mickmister/openlint, esbuild). Caches and Playwright browsers use a secret-free HOME outside retained invocation evidence. No application dependency install was performed locally; see the live-2 capacity finding below.

## Actual launch envelope and remote task contract

Read-only inspection observed workspace `vk-46e5-vd-multi-instanc`, reference `ws-112ddba5d5a701238022cf9d6319f65d`, engagement `vd-workspace-46e5772c-a538-498f-b3ae-4d7073dddc39`, manifest blob `72ad60a626c1cf7fed271f9bb21c14e2dddd62c0`, documents commit `f62d3560dfe7a5a1677e667cc7b125f12e01da2a`. **Parent must reread immediately before first launch**, retain that exact envelope, and reuse it for inspection/retries of the same occurrence; do not silently refresh a witness after admission.

```json
{"version":1,"workspace":"vk-46e5-vd-multi-instanc","key":"github-ultimate-form-descriptions-code-blocks-1","witness":{"workspaceRef":"ws-112ddba5d5a701238022cf9d6319f65d","engagement":"vd-workspace-46e5772c-a538-498f-b3ae-4d7073dddc39","manifestVersion":"72ad60a626c1cf7fed271f9bb21c14e2dddd62c0","manifestCommit":"f62d3560dfe7a5a1677e667cc7b125f12e01da2a"},"task":"The hosted app in github-ultimate must have its form descriptions render code blocks properly. Discover and repair webapp/src/features/reviews/ReviewForm.view.tsx form, question and choice descriptions using sanitized Markdown/code blocks. This repair alone is the authorized hosted-freeze exception. Preserve form/answer/accessibility semantics; no redesign or unrelated edits. Read AGENTS and existing renderers/tests. Implement tests/form-description-code-blocks.test.ts for actual rendering and sanitization, and tests/webapp-storybook/form-description-code-blocks.spec.ts with actual production-component phone/tablet/desktop portrait/landscape scenarios. Use the existing Playwright webapp-storybook existing project and stories. The trusted check prepares frozen dependencies, runs these tests plus review-requests tests, lint:ui, test:ui-policy, webapp:check, webapp:build and the new Playwright scenarios. Fix failures rather than weakening checks. Preserve layered human WIP, commit actual source/tests, submit the complete vector for independent review. Do not edit other workspace repositories or generate another occurrence."}
```

The native implementer must create both named regression files. Existing application scripts and AGENTS at source `a70436ca1ded6ccff0f28be7bcd608b9723ce4b9` were inspected read-only: webapp shares root workspace lock; playwright.webapp-storybook.config.ts launches the existing Storybook with pnpm (no Python path selected). `devframe:github-ultimate-form` is not install-only: missing test files or any preparation/test/UI/static/build/browser failure rejects qualification and flows back to native correction/review. Browser caches stay out of evidence. Browser scenarios qualify emulation only; parent owns final UI/physical-device evidence.

## Registration/deployment order and commands (parent only)

1. Independently review the integrated candidate; publish it to default via parent-owned integration. Both new workflow files and catalog must be on the **default branch** before workflow dispatch registration can work. Do not dispatch old dogfood/process contracts as this path.
2. Set `REMOTE_RECEIVER_JSON` from the reviewed non-secret policy with exact reviewed runtime commit, real model, intended existing prefix. Confirm current default contains the new files and `gh workflow list --repo mickmister/gh-agentic-workflows` lists both workflows. Existing PAT must have numeric actor 369155458 and push/current Actions privileges on deployment/runtime/source repositories and read access to nugs storage; tests cannot prove live token permissions.
3. From the existing attached root, read context and manifest using installed published nugs, without selecting/repairing anything:
   `HOME=/home/vkuser nugs workspace context`
   `HOME=/home/vkuser nugs documents read --name workspace/manifest.json`
   Save the exact bounded envelope as private/local `launch.json` (no credentials).
4. Parent launch command:
   `gh workflow run workflow-remote-admit.yml --repo mickmister/gh-agentic-workflows --ref vk/46e5-vd-multi-instanc -f operation=admit -f launch="$(<launch.json)"`
   The local OAuth merely requests this trusted entry; automation `/user` authorization and dispatch occur **inside Actions with AGENT_GITHUB_PAT**, never silently using local OAuth as automation PAT. This does not qualify installed OpenCode/MCP wiring.
5. Inspect compact admission summary/outputs for execution/spec digest and receiver via `gh run list` / `gh run view --repo ... RUN_ID`. For interruption/uncertainty, use the **same envelope** with `-f operation=inspect` on the entry. This performs authenticated status/read only and reports retained phase/state/provider; it never dispatches. Repeated `admit` also never redispatches an attempted record. Do not change key to bypass an uncertain result.
6. Exact private record location is `remoteRecordKey(prefix,{accountScope,engagement,workspaceRef,workspace,actor},execution)`. Use canonical portable helpers, not hand-built paths/bucket scanning. Inspect record provider/run correlation, private native/evidence manifest references, exact sourceSubmission/integrated/check/review/delivery vector and actual Git remote tips. A green job alone is insufficient. Existing `workflow_evidence` and private storage read adapters provide authorized read-only reconciliation; raw native/session payloads stay private S3 and are never uploaded as Actions artifacts. Lost claims/ACK or partial delivery require explicit reconciliation, not takeover/replay.

## Qualification and live boundaries

Controlled tests use real published CLI/private Git, production admission/host and SDK CAS transport, selected env PAT fixture, token rotation, same-key reuse and lost dispatch ACK with no duplicate send. Receiver and actual pinned native conflict/correction/review witnesses remain intact. Source helper tests prove fixed preparation/check sequencing and install/test/build failure propagation; they do **not** claim the absent remote application repair or live app build has succeeded. No real model/source effects were run locally. Final qualification: affected remote/Git/admission/service/Actions suite **48/48** (`/tmp/remote25-live-focused.log`); deployed PAT development-spine regressions **13/13** (`/tmp/remote25-live-spine.log`); workflow-tools **105 passed, 1 skipped /106** (`/tmp/remote25-live-tools.log`); separate actual pinned native **2/2** (`/tmp/remote25-live-native.log`, retained `/tmp/remote-native-8Nd6ck` and `/tmp/remote-native-1gce65`); final static checks passed (`/tmp/remote25-live-check.log`). Correction: the original unstaged `git diff --check` missed committed trailing whitespace; live-2 fixes it and checks the full deployed-default-to-candidate range. The final affected suite also executes the native witnesses after the graph timeout adjustment. Catalog schema and all resource-closure paths separately validated. No unrelated full runtime rerun is claimed; approved runtime-6 had independent 334/8 qualification, while this integrated increment runs its affected paths and deployed PAT regressions. Dependencies installed once with the requested explicit shared pnpm store/cache and frozen lock; pinned Spec Kit restored once with frozen uv. Commit identities are in the handoff. Parent must inspect actual live source checks, provider identity, native sessions and contribution facts after launch.
