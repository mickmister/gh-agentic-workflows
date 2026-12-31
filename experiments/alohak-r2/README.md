# Alohak: isolated native review on the standalone S3/R2 candidate

Focused runnable increment, not a replacement UI or a backend selector. This
consumer runs the **existing** `local-release` workflow and form validation from
`../remote-composition-protocol/src/local-runner/{workflows,forms,catalog}.ts`.
Bootstrap stages those files byte-for-byte; there is no second workflow implementation.
The legacy runner, tests and data are unchanged. No Postgres, PGlite, recovery
fork, SQL, file lock, model, Docker or external service is on this execution path.

## Reproduce (Node 22.23+, machine pnpm 10.33.2)

From this directory, supply a read-only local Git checkout containing the exact
approved commit. No network Git fetch, sibling node_modules or checked-in adapter
copy is used. `.build`, `dist` and node_modules are ignored. For a clean rebuild,
remove **only this directory's** `.build`, `dist` and `node_modules` first.

```sh
node --experimental-strip-types bootstrap.ts /path/to/tanstack-r2-upstream
pnpm install --ignore-workspace --frozen-lockfile --ignore-scripts
# Installed typecheck is intentionally separate from tests:
./node_modules/.bin/tsc -p tsconfig.json --noEmit
./node_modules/.bin/tsc -p tsconfig.json
node --test --test-concurrency=1 dist/test/recovery.test.js
```

No package scripts are required. Bootstrap verifies commit
`d95389ad1fba4a2a6cfa7e8d3709e7c80c833c9b`, archives **only**
`standalone/workflow-store-s3` (NOT `packages/workflow-store-s3`), installs with
that package's frozen lock and scripts disabled, and invokes its installed tsc.
The consumer's separate frozen lock installs the emitted public package export
through a local `file:` dependency, with official npm core **0.0.5** and runtime
**0.0.4**. `--ignore-workspace` keeps the existing experiment's fork overrides out.
Tests verify actual consumer AND installed adapter resolution and versions.
After changing adapter build products, clean/restage/reinstall rather than using
a stale pnpm file-package snapshot. No runtime monkeypatches or private imports.

## Callable API

Import `createR2Runner` from `dist/src/runner.js`; provide the standalone store's
explicit options. The maintained `test/worker.ts` is a concrete **loopback-only**
caller and intentionally refuses provider endpoints. It uses dummy local fixture
signing strings, not ambient credentials. There is no provider CLI here.

* `run('local-release', { release: '1.2.3' }, runId)` validates input, conditionally
  creates once, checks the atomic creation result, claims a unique UUID owner,
  and drives the real handler to pause. An `existing` result rejects without
  claiming or driving—even with identical input. No existence precheck is used;
  recovering existing work requires the separate explicit `recover(runId)` call.
* `inspect(runId)` returns the native form and exact workflow ID/version,
  step, signal name and last durable event revision. There is no discovery scan.
* `answer(review, answers)` reloads that wait, compares every identity field,
  normalizes answers against the **persisted** form and calls conditional native
  admission once. It does **not** drive. Only `delivered` is success. Stale,
  already answered, malformed and non-admitted requests fail, without blind retry.
* `recover(runId)` explicitly claims and drives the known persisted run, including
  an accepted pending envelope after process exit. Terminal states return without
  replay. Unknown versions/IDs fail closed.
* `status(runId)` reads persisted output; `close()` disposes the SDK client.

Every drive uses `claimSingleRun`, a fresh owner and opt-in renewal (60-second
lease, 10-second interval). The workflow is loaded before claiming; then the
adapter's `drive()` owns release on every exit. The consumer does not issue a
second release or retry after an uncertain drive/release outcome. There is no direct
`defineWorkflowRuntime` store injection. True conditional writes are required.
The adapter atomically binds admission to the latest native wait/version/history,
rejects conflicting answers and consumes the envelope with native resolution.
This workflow has one immutable review wait; the API is not a general multi-wait
or workflow-migration admission protocol. It is not an authorization boundary.
There are no effectful callbacks here: readiness calculation never deploys.
Adding effects requires separate `worker.protect`, cancellation and receiver-side
idempotency/fencing design; this increment grants no exactly-once effect claim.

## Meaningful focused verification

The test reuses the pinned candidate's real loopback conditional S3 HTTP fixture,
with the SDK serializer/signing path. Each operation runs in a **new OS process**
with only PATH in its environment. Processes share only the loopback object
service, not a runner closure, database, disk state or live worker. It verifies:

* real review pause and release-specific form; invalid input/unknown run denial;
* rejection of wrong workflow/version/step/name/revision and malformed answers,
  with unchanged durable history;
* one accepted answer, admitting process exit **before drive**, then direct
  resubmission of the retained original descriptor to the callable `answer()` API
  (no test-worker pre-inspection), which rejects both before recovery and after finish;
* duplicate IDs with conflicting release input AND a different workflow, tested
  while paused, with an admitted pending delivery, and after terminal completion.
  Original run, pending delivery, history, full object bytes and ETags stay
  unchanged, and the duplicate requests issue no mutation requests;
* injected failed conditional resolution, pending envelope preservation, another
  fresh worker recovery, exact final normalized output, immutable history prefix,
  one `SIGNAL_RESOLVED` and one `RUN_FINISHED`;
* terminal recovery/readback does not append events; actual request counts logged.

The loopback service stays alive in the test parent; this proves worker restart,
not service or machine power-loss durability. The first test run exposed two
incorrect test assumptions (ESM-only export resolution and native finish event
name); those were corrected, not hidden or waived. Raw command logs and exit
codes are retained privately under the task's assigned evidence directory, not
committed. Repair verification used the existing installed dependencies; no new
install or bootstrap was needed. Fresh commands/logs/exit files are in the private
`wave3/repair-r2/` task evidence directory. Actual repair results:

| Command (from this directory unless noted) | Result |
| --- | --- |
| Bootstrap and frozen install shown above | prior increment exit 0; not rerun for this repair |
| `./node_modules/.bin/tsc -p tsconfig.json --noEmit` | exit 0 |
| `./node_modules/.bin/tsc -p tsconfig.json && node --test --test-concurrency=1 dist/test/recovery.test.js` | exit 0; 2 passed, 0 failed; 137.462 seconds |
| Root `node_modules/.bin/tsx scripts/lint-padding.mts --fix`, then without `--fix` | both exit 0; 0 warnings/errors |

The successful repair run recorded 97 GETs and 17 PUTs (including the injected
failed resolution). Counts are observations, not provider cost estimates. The
initial increment's failed and passing logs remain in its original evidence
location; this repair has fresh separate passing logs.

## Qualification limits / non-goals

This is an isolated consumer increment, **not live R2 qualification** and not an
elimination of PostgreSQL from the entire repository. Provider consent and
qualification belong to the parent, separately from this main outcome. No live
provider writes or credentials were used. No later interview or model run is part
of this repair's main verification; the prior increment's separate exit interview
is not runtime evidence.

Unsupported: grouped-goal SQL queries, global inbox/discovery/sweep, UI wiring,
progress projection, autonomous scheduling, continuous timers, schema migration,
workflow version migration, arbitrary effect replay, all crash cuts, cross-host
clock skew, service durability, malicious writers and broad concurrency/load.
No recovery daemon or backend selection was added. Renewal is cooperative and
can expire under slow storage/event-loop delay; a failed claim/write is surfaced,
not retried. Ambiguous admission requires explicit readback/reconciliation, not a
new signal ID. Existing adapter bounds remain: default 1 MiB full-document
rewrites, persisted 1100 ms minimum PUT spacing, bounded scans, no independent
writers/lifecycle deletion. `conditionalWrites: true` acknowledges previously
qualified provider semantics, it does not establish them. Review the staged
standalone README and `qualification/README.md` for the full limits. This suite
does not rerun the adapter's whole qualification suite or legacy experiment tests.
