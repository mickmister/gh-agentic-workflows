# Live preparation correction 2

Baseline-only source readiness follow-up: see `REMOTE-LIVE-3.md` for receiver-matched OS/Node pins, explicit bootstrap cache flags, and scoped parent publication/dispatch commands. Fresh application qualification remains open.

Base: `0ff77620a62baa4867d26c69073de4f753574a52`. See `REMOTE-LIVE-CONTRIBUTION.md` for the unchanged concrete v3 policy, account 369155458, existing secret mapping, workspace witness and stable-key launch envelope. This correction does not change admission, dispatch, identity, S3 layout, provider/source pins or uncertainty policy.

## Closed: actionable native check diagnostics

Initial `review-input` and subsequent `begin` now carry `checks:{bundle,passed,entries}`. Entries include member/repository/candidate, pass/fail and bounded stdout/stderr tails (2,000 chars each, at most 16 members). Failed subprocess stdout is retained too: Node's test runner reports concrete failures to stdout even when stderr is empty. Diagnostics are available only if the retained bundle identity AND every member/repository/tip match the current clean submitted vector. Edited/unsubmitted or newly submitted vectors receive `checks:null`. Historical journals are not rewritten. Destination integration's existing checks/conflict payload remains unchanged.

Real subprocess test exits 23 with concrete stderr through production `runSourceCommand`; Git mechanics regression exits 17 with a concrete build error and verifies both payloads and stale-vector isolation. The native witness deliberately submits a failing source test, delivers the concrete test failure to reviewer and correcting implementer through actual Pi messages, commits a real correction, then preserves real textual destination conflict resolution, integrated reviewer revision, second-repository correction and final exact-vector publication to private fixture refs. Synthetic inference only, no live application/model/publication acceptance.

Retained final successful native proof: `/tmp/remote-native-2G09SC/check-diagnostic-payloads.json` and its invocation/session products; managed-read fixture `/tmp/remote-native-6A0MGt`. Assertions inspect the current authored user message, not earlier resumed session history. Earlier passing evidence is also retained at `/tmp/remote-native-0qesO8` and `/tmp/remote-native-3XdkTk`. `/tmp/remote25-live2-native.log`: 2/2. A prior failed native diagnostic assertion revealed that failed Node TAP output was on stdout; its evidence remains `/tmp/remote-native-Ms6wUH`, not represented as a pass.

## Preparation contract and explicit cache invariant

Every source helper pnpm command explicitly carries:

```
--store-dir /var/tmp/vibe-kanban/worktrees/.pnpm-store/v11 --cache-dir /home/vkuser/.cache/pnpm
```

A credential-free HOME-local **executable wrapper only** forwards those same explicit flags for nested application/Playwright pnpm script invocations. It creates no HOME package store. Environment also fixes npm_config_store_dir/cache_dir. Cache directories are external to private native evidence; no source dependency tree is installed through a sibling symlink. Admission/receiver workflow dependency install now explicitly uses the same flags, with runner-local directory preparation. Existing frozen lock and explicit native-sidecar rebuild allowlist remain. Production feature qualification still requires both remotely authored feature test files and stops on any failing command.

New `--baseline` mode is distinct: it requires existing review-request/browser test files, installs frozen dependencies, rebuilds the same native sidecars, runs existing review-requests, lint:ui, test:ui-policy, webapp:check, webapp:build, Chromium preparation and existing Storybook `reviews.spec.ts`. It reports each real command, continues checks to expose multiple baseline failures, and returns nonzero if any failed; preparation failure stops immediately. It does not create feature files, weaken the contribution check or repair source.

## OPEN: real application preparation qualification — capacity blocked

A fresh **clean** shared-object Git checkout at exact application `a70436ca1ded6ccff0f28be7bcd608b9723ce4b9` was created at `/tmp/remote25-live2-baseline-48OrB0/application`. No dependencies installed, source edited, feature tests fabricated or baseline success claimed. Evidence `/tmp/remote25-live2-capacity.log` records exact HEAD, empty status and capacity:

- Checkout logical bytes: 8,765,615 (about 12 MB allocated).
- Available filesystem bytes at gate: **5,440,122,880** (below the required 6 GB reserve before installing anything).
- Read-only reference measurement of existing app dependency products: **1,007,857,631** logical bytes.
- Existing browser products: **711,397,694** logical bytes.
- Observed products total **1,719,255,325 bytes**, excluding temporary build/rebuild/install/output overhead. Shared pnpm hardlinks might reduce actual allocation, but cannot guarantee a preserved reserve. No cold download requirement and no sibling products reused by symlink.

Thus even an optimistic measured-footprint budget needs at least **7.72 GB available** to retain a decimal 6 GB reserve; use **12 GB available** for a bounded build/browser qualification including transient output. Space fluctuated substantially with concurrent work, so there is no safe local install projection. No shared cache/store or another agent's products were removed. No npm install/ci was used.

### Smallest parent-executable remote qualification route

`.github/workflows/workflow-remote-baseline.yml` is independently reviewable and has no contribution/admission/storage/model/publication mechanism. It checks out runtime from the parent-selected reviewed ref and the application at the literal exact commit above; checkout PAT use is limited to fetch and persist-credentials=false. All checks run under `env -i` with only PATH/HOME/LANG before the helper constructs its reduced environment. It requires 12 GB free, uses the fixed cache directories/commands, reports actual baseline failures and always checks that source stayed clean. No artifacts contain native or credential payloads; bounded check output is ordinary CI log output.

After independent source review and parent-owned publication so the workflow is registered:

```sh
gh workflow run workflow-remote-baseline.yml \
  --repo mickmister/gh-agentic-workflows --ref vk/46e5-vd-multi-instanc
gh run list --repo mickmister/gh-agentic-workflows --workflow workflow-remote-baseline.yml
gh run view --repo mickmister/gh-agentic-workflows RUN_ID --log
```

This is a proposal necessitated by disk constraints, **not a completed qualification or mandatory product read-only-first trial**. Parent must retain actual baseline results and address infrastructure findings; application baseline defects must be reported honestly, not suppressed. Feature repair remains future Actions agent work.

## Contribution deployment contract, unchanged

Use sample v3 policy in `REMOTE-LIVE-CONTRIBUTION.md`, replacing REVIEWED_COMMIT with the independently reviewed runtime pin, selecting actual model and exact existing storage prefix. Keep numeric actor 369155458, all three manifest mapping grants, only github-ultimate contribution selection, and singleton check marker `devframe:github-ultimate-form`. Parent rereads actual attached published-nugs witness immediately before the **first** admission, saves the envelope, then:

```sh
gh workflow run workflow-remote-admit.yml \
  --repo mickmister/gh-agentic-workflows --ref vk/46e5-vd-multi-instanc \
  -f operation=admit -f launch="$(<launch.json)"
# After uncertainty, same original envelope, no fresh occurrence:
gh workflow run workflow-remote-admit.yml \
  --repo mickmister/gh-agentic-workflows --ref vk/46e5-vd-multi-instanc \
  -f operation=inspect -f launch="$(<launch.json)"
```

Private canonical record/provider/native/check/review/Git delivery readback remains necessary; job success alone is not application/publication proof. No operational settings, live dispatch or app repair occurred here. Final affected suite: **49/49** (`/tmp/remote25-live2-allfocused.log`), including real published nugs, admission/receiver/CAS/rotation/uncertainty and Git publication fences; final strengthened-current-message native **2/2** (`/tmp/remote25-live2-native.log`). Static lint, tools/runtime/v2 type checks pass (`/tmp/remote25-live2-check.log`), each invoked with explicit shared pnpm flags rather than the root umbrella's implicit nested pnpm commands. Real helper subprocess and wrapper witnesses pass in `remote-runtime.test.ts`. No dependency reinstallation, full-runtime rerun or fresh-application-check success is claimed. Committed-range whitespace check uses `git diff --check 8273f9f HEAD` after commit; final commit/tree/range hashes accompany the final response.
