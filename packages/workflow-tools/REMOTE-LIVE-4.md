# Live-4: correct Playwright positional filter parsing

Base: `72f545a63efac66e556aac79a7360f44be387030`, published by parent after baseline-only source approval. No publication or dispatch performed by this worker.

## Actual Actions evidence supplied by parent

Run https://github.com/mickmister/gh-agentic-workflows/actions/runs/49925239051 at exact base, Ubuntu 24.04 / Node 22.23.4, literal app `a70436ca1ded6ccff0f28be7bcd608b9723ce4b9`: **settled failure**, source-cleanliness **passed**. Frozen install, native-sidecar rebuild, review-request tests, lint:ui, test:ui-policy, webapp:check, webapp:build and Chromium installation all passed. Browser command failed before executing tests because variadic `--project existing reviews.spec.ts` treated the filename as a second project. These are parent-supplied live results, not independently rerun locally here. Browser execution remains unqualified.

## Minimal correction

Both baseline and actual feature invocation now use shared fixed `formBrowserArgs(feature)`:

```
pnpm --store-dir /var/tmp/vibe-kanban/worktrees/.pnpm-store/v11 --cache-dir /home/vkuser/.cache/pnpm exec playwright test reviews.spec.ts --config playwright.webapp-storybook.config.ts --project existing
# Actual future contribution uses form-description-code-blocks.spec.ts instead.
```

The filter precedes named options and the project value is last. No check removed, no feature fixture fabricated, no application repair. Existing environment/cache/credential/witness/admission/native/Git contracts remain unchanged.

## Real parser witness and limits

`remote-playwright-args.test.ts` includes an opt-in read-only actual parser regression using `REMOTE_PARSER_APP` pointing to already installed application dependencies, never installing or writing source. Local app HEAD was `86ef4b95057f046d1ad297c9ea41bf3ae164022b`, NOT the full pinned baseline tree. The regression verified actual working-file Git hashes of `playwright.webapp-storybook.config.ts` and `tests/webapp-storybook/reviews.spec.ts` exactly equal the literal a70436ca blobs; installed @playwright/test **1.64.1** equals that commit's lockfile resolution. Other dependency/source changes are not claimed equivalent.

Actual pnpm/Playwright parser results (reduced PATH/HOME/LANG/CI, explicit shared flags):

- Old ordering reproduces `Project(s) "reviews.spec.ts" not found`, nonzero.
- Corrected baseline `--list` succeeds: **53 tests in 1 file**, all existing project.
- Corrected feature filter `--list` reaches discovery, reports **No tests found**, not invalid project. This is expected: feature tests belong to the future agent and were not created locally.

`--list` does not launch Storybook/browser or prove browser scenarios pass. No install, model, app edits, local feature tests, dispatch or source publication occurred.

Verification:

- Opt-in actual parser suite **2/2 passed**, `/tmp/remote25-live4-parser.log`.
- Production remote-runtime focused suite **9/9 passed**, `/tmp/remote25-live4-focused.log`.
- Lint **366 files** and runtime type-aware checks **305 files** passed, `/tmp/remote25-live4-check.log`, explicit shared pnpm flags.
- Committed ranges checked from prior base and deployed 8273f9f after commit. Exact commit/tree/range hashes accompany final response. No broad/native suite rerun.

## Parent-only baseline retry, after independent source review/publication

Prior run is a definite settled baseline-only failure, not an uncertain contribution. Parent may publish the newly reviewed source to default/dispatch ref, verify exact run head, and obtain the missing browser evidence:

```sh
gh workflow run workflow-remote-baseline.yml \
  --repo mickmister/gh-agentic-workflows --ref vk/46e5-vd-multi-instanc
gh run list --repo mickmister/gh-agentic-workflows --workflow workflow-remote-baseline.yml
gh run view --repo mickmister/gh-agentic-workflows RUN_ID --json headSha,event,status,conclusion,url
gh run view --repo mickmister/gh-agentic-workflows RUN_ID --log
```

Retain all actual command results and always-run cleanliness result. Baseline literal app remains a70436ca; runtime is reviewed published event SHA. This retry grants no admission/model/Git publication authority and no permission to replay an uncertain contribution. Full contribution acceptance remains pending actual baseline browser execution and later agent-authored feature work/review/publication. Prior policy/envelope/reconciliation contract remains documented in REMOTE-LIVE-CONTRIBUTION.md and REMOTE-LIVE-2.md; baseline publication scope is described in REMOTE-LIVE-3.md.
