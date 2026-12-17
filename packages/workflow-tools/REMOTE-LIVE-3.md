# Baseline-only source publication/dispatch handoff

Base: `a7299779d749a0e3ff09f9150754bacbd4220552` (live-2). This increment closes only the two small source findings from the complete live-2 review. **Fresh application baseline evidence is still absent; full contribution execution/acceptance remains withheld pending assessment of that evidence.** Baseline-only publication/registration and dispatch can be reviewed independently; approval of a successful contribution is not a prerequisite for obtaining its missing preparation evidence.

## Source corrections

- `.github/workflows/workflow-remote-baseline.yml` now matches receiver exactly: **ubuntu-24.04 / Node 22.23.4**. Runtime checkout uses the dispatch event's immutable GitHub SHA (checkout's default when ref is omitted), not an independently moving branch lookup. Parent must dispatch the reviewed published ref and verify the run's head SHA. Application checkout remains literal `a70436ca1ded6ccff0f28be7bcd608b9723ce4b9`.
- Independently pinned runtime preparation in `remote-bootstrap.ts` now imports the existing shared `sourcePnpmArgs` and explicitly prepends `--store-dir /var/tmp/vibe-kanban/worktrees/.pnpm-store/v11 --cache-dir /home/vkuser/.cache/pnpm` to its frozen, ignore-scripts install. No new configuration/framework or machine-wrapper assumption. Checkout, manifest validation, admission/source pins, dynamic import of pinned runtime, and reduced secret-free setup environment are unchanged.
- Audited relevant remote bootstrap/native/actions/source-check and native-engine-launch setup. Bootstrap has one pnpm install plus frozen uv sync (`--python 3.12.16 --no-dev`); no nested pnpm setup inside native launch. Admission/receiver workflow installs already carry explicit flags and prepare runner-local shared directories. Source-check direct commands and nested pnpm wrapper already carry explicit flags. No additional npm install/ci path was found in this setup chain; no broad installer migration performed.

Baseline still has contents:read, persist-credentials:false on both checkouts, PAT only for application checkout, 12 GB capacity gate, reduced `env -i` check environment, fixed substantive existing tests/static/build/browser checks, fail-closed preparation and aggregate failure reporting, and always-run unmodified-source check. No inference/model, admission, S3, source publication, application repair or newly authored feature tests are part of baseline.

## Parent-only baseline publication and dispatch

1. Independent Astra reviews this exact increment/integrated source for **baseline-only** publication/dispatch scope. Exact commit/tree/range identities are supplied in the final response. Parent integrates using its normal reviewed Git process; this worker has not pushed or merged operational branches. Parent must not interpret this narrow source readiness as contribution acceptance.
2. Publish the reviewed workflow/helper source to the repository default branch so `workflow-remote-baseline.yml` registers. Ensure the dispatch ref contains the exact reviewed source. No `REMOTE_RECEIVER_JSON`, model/S3 secret wiring or contribution dispatch is needed for this workflow. Existing `AGENT_GITHUB_PAT` is used only for the fixed application checkout.
3. Confirm registration and dispatch the reviewed published ref (use the existing branch only once its head is the reviewed published source):

   ```sh
   gh workflow list --repo mickmister/gh-agentic-workflows
   gh workflow run workflow-remote-baseline.yml \
     --repo mickmister/gh-agentic-workflows --ref vk/46e5-vd-multi-instanc
   gh run list --repo mickmister/gh-agentic-workflows --workflow workflow-remote-baseline.yml
   gh run view --repo mickmister/gh-agentic-workflows RUN_ID \
     --json headSha,event,status,conclusion,url
   gh run view --repo mickmister/gh-agentic-workflows RUN_ID --log
   ```

4. Retain run/head SHA and every actual baseline command result plus the always-run source-cleanliness result. Separate infrastructure failures from genuine application baseline defects; do not suppress failures. Assess these results before deciding contribution readiness. The current task authorizes no worker dispatch or live effects.

The stable occurrence/key, numeric actor/current authorization, existing PAT history, conventional nugs helper, runtime-6 witness, canonical private S3/CAS, provider/Git uncertainty fences and native vector-bound correction/review behavior are unchanged. Existing contribution policy/envelope/reconciliation contract remains in `REMOTE-LIVE-CONTRIBUTION.md` and `REMOTE-LIVE-2.md`; do not invoke contribution `operation=admit` as part of baseline qualification or generate new occurrences after uncertainty.

## Actual local verification and limitations

- `remote-runtime.test.ts`: **9/9 passed**, `/tmp/remote25-live3-focused.log`. Includes production published-nugs/admission/receiver composition and real helper subprocess/wrapper tests; added assertions compare exact baseline/receiver Node and OS, fixed application commit, credential persistence, capacity gate, always-run cleanliness and bootstrap explicit flags/frozen uv setup.
- Lint **365 files** and runtime type-aware/type checks **304 files** passed, `/tmp/remote25-live3-check.log`. Both pnpm invocations explicitly selected shared store/cache.
- Full committed ranges from live-2 and deployed `8273f9f` checked after commit; exact identities accompany final response.
- No dependency installation, app checks, disk-heavy native rerun, operational mutation, publication or dispatch. Previous independently accepted native/diagnostic evidence is retained, not relabeled as rerun here. Missing fresh application qualification is deliberately still open and is the purpose of the baseline-only route.
