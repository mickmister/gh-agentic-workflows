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
signing strings, not ambient credentials. The production operation CLI below is
separate from provider qualification; it does not run qualification or cleanup.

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

## Stdin-only operation CLI (after parent-owned provider qualification)

`src/cli.ts` executes exactly one JSON command per process and exits. No command
arguments are accepted. Build using the installed tsc above, then run
`node dist/src/cli.js` inside the parent's existing **Varlock-supplied** environment.
This CLI neither invokes Varlock nor reads dotenv files, credential files or
sessions. Do not put secrets in argv, shell history, stdin commands or logs.
No provider command was executed for this increment.

Required explicit environment (no defaults or ambient credential fallback):

| Variable | Contract |
| --- | --- |
| `AWS_ENDPOINT_URL_S3` | HTTPS origin `https://<32-lowercase-hex-account>.r2.cloudflarestorage.com`; no userinfo, nonstandard port, path, query or fragment |
| `S3_CACHE_BUCKET` | Existing private bucket, 3–63 lowercase letters/digits/hyphens |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Explicit scoped credentials supplied by Varlock |
| `AWS_DEFAULT_REGION` | Explicit region (normally `auto` for R2) |
| `ALOHAK_R2_PREFIX` | Dedicated isolated `deployment/<name>/`, name 1–64 ASCII alphanumeric/underscore/hyphen, first character alphanumeric |
| `ALOHAK_R2_CONDITIONAL_WRITES` | Exactly `QUALIFIED`, an operator assertion of **completed** qualification, not a qualification mechanism |

The parent must verify least privilege, bucket privacy, isolation, no independent
writers/lifecycle deletion, and conditional-write semantics before supplying that
assertion. `test/`, `qualification/`, arbitrary prefixes and loopback endpoints
are rejected by ordinary execution. stdin cannot set endpoints/configuration.
There is no bypass environment variable or CLI flag for local tests.

Each of these is a separate stdin JSON document, not a batch or JSONL stream:

```json
{"operation":"run","runId":"release-2026-01","workflowId":"local-release","input":{"release":"1.2.3"}}
{"operation":"inspect","runId":"release-2026-01"}
{"operation":"status","runId":"release-2026-01"}
{"operation":"recover","runId":"release-2026-01"}
```

`runId` is mandatory, stable and 1–128 ASCII alphanumeric/underscore/hyphen
characters, starting alphanumeric. `local-budget` is also supported with its
existing input schema. Duplicate IDs reject; only `recover` resumes existing work.
Retain the complete JSON returned by `inspect` privately. To answer, send:

```text
{"operation":"answer","review":<complete retained inspect object>,"answers":{"checks":["tests","docs","rollback"],"summary":"Reviewed"}}
```

The placeholder must be replaced with the original object, without altering its
run/version/wait/revision. Do not obtain a fresh descriptor merely to force a
stale answer through. Answer admission returns `{"kind":"delivered"}` and exits
**without driving**; explicitly issue `recover` for that ID, then `status` to read
persisted output. An uncertain outcome is not permission to invent a new ID,
retry a mutation or replay effects; use explicit private readback/reconciliation.

stdout contains only the requested JSON result (or `null` for absent inspection /
status), with no progress logs. Treat it as private: it contains forms, inputs,
answers and outputs. Use an existing private pipe or owner-only files (`umask 077`),
not shared terminals or hosted logs. Failures return exit 1, empty stdout and one
fixed stderr code: `ALOHAK_CONFIG_INVALID`, `ALOHAK_COMMAND_INVALID` or
`ALOHAK_OPERATION_FAILED`. No raw validation/SDK exceptions or credentials are
printed. There is no CLI-imposed command byte limit; unknown fields and multiple
commands reject. JSON is buffered in memory, so available host memory still
applies; existing workflow schemas and adapter document limits are unchanged.
Operation plus close failures emit exactly one error line, with no partial result.
The process does not spawn subprocesses, scan runs, delete objects, retry operations
or obtain cleanup authority. Configuration validation is not authorization.

### CLI verification in this increment

```sh
./node_modules/.bin/tsc -p tsconfig.json --noEmit
./node_modules/.bin/tsc -p tsconfig.json
node --test --test-concurrency=1 dist/test/cli.test.js
```

Separate installed typecheck: exit 0. Compiled focused CLI tests: **3 passed,
0 failed**, exit 0, 18.760 seconds; loopback recorded 37 GETs and 14 PUTs.
Root padding fix and verification: exit 0. Fresh logs/commands/exit codes stay
private in the assigned `wave3/handover-r2/` evidence directory.

Tests exercise production validation before a forbidden factory, malformed and
stale commands, missing credentials, endpoint/namespace restrictions, fixed errors
even when a synthetic SDK exception contains synthetic credential strings, and
the actual executable's fail-closed path with an empty environment. The real
command dispatcher uses the existing loopback fixture via an **internal injected
factory only**, constructing and closing a new runner for each operation. No
production guard is weakened. It runs the existing release workflow, retains the
descriptor, admits once, explicitly recovers and reads exact persisted output,
and checks a real injected transport failure emits only a fixed error.

This CLI suite does not claim fresh OS processes for every successful operation;
that property remains covered by the previous approved recovery suite. The latter
was not replayed because runner/adapter logic is unchanged; only its test-only
scenario supervision increased from 150 to 300 seconds (not a product deadline).
No installs, cloud testing, live credentials, model calls or later interviews
were part of this CLI verification.

## Offline application qualification worker — live host integration blocked

This increment deliberately stops at the permitted **offline worker** fallback.
`src/application-worker.ts` exports `applicationAction(scope, options, action)`
for the existing synthetic `local-release` workflow, plus configuration/scope
validators. It is not a provider command, scheduler, reservation service or
cleanup utility. There is no stdin endpoint/prefix override or live executable.
Ordinary `src/cli.ts` still rejects every qualification prefix.

### Why a safe provider command was not added

The pinned `.build/adapter/qualification/run.ts` exports `runQualification()`
and `qualificationReport()`, but reservation, fresh UUID child creation, child
launching and scoped discover-before-delete cleanup are local closures inside
the full provider scenario. Reusing that function would rerun unrelated provider
qualification and launch its hardcoded adapter worker, not the existing application
runner. Those ownership/cleanup primitives are not public package exports. Copying
them here would create a second security-sensitive cleanup implementation.
No adapter changes, copied harness or destructive calls were added.

The future host must first expose/reuse a reviewed reservation and cleanup
boundary: fresh random UUID child under exactly
`qualification/tanstack-workflows-vk-46e5/`, successful create-only ownership
acknowledgment before granting scope, no authority after ambiguous reservation,
full bounded discovery before deletion, child teardown before cleanup, marker last,
no destructive retry, and a verified-empty or explicit unknown-residue report.
Until that integration is available, **do not run this worker against R2**.
Parent-owned user consent and completed provider qualification remain prerequisites,
not outcomes of these offline tests.

### Worker contract and future configuration preparation

`HostOwnedScope` requires `attempt`, exact base-plus-UUID `prefix`, and
`ownership: 'host-reservation-acknowledged'`. The worker validates that shape and
requires matching store options with `conditionalWrites: true`; a typed string
is **not proof of ownership** and cannot mint cleanup authority. The future host,
not the worker, must generate the fresh UUID and attest an actual acknowledged
reservation. The offline test owns a fresh empty loopback service instead.

`validateApplicationConfiguration()` performs no I/O and grants no authority.
It requires the ordinary CLI's canonical HTTPS R2 origin and explicit AWS
credentials/bucket/region/`ALOHAK_R2_CONDITIONAL_WRITES=QUALIFIED`, plus:

* `ALOHAK_APPLICATION_PREFIX=qualification/tanstack-workflows-vk-46e5/` exactly;
* `ALOHAK_APPLICATION_WRITE=I_ACCEPT_ISOLATED_TEST_WRITES`;
* `ALOHAK_APPLICATION_PROVIDER=QUALIFIED`.

These operator assertions are not verified qualification receipts. No real
configuration was loaded. The offline worker takes host-owned typed options;
there is intentionally no live bridge from this validator to a launching command.
Future secret isolation should follow the pinned harness: restricted child env,
IPC configuration, no credentials in argv, payload logs or public receipts.

### Reproduce offline verification with installed dependencies

```sh
./node_modules/.bin/tsc -p tsconfig.json --noEmit
./node_modules/.bin/tsc -p tsconfig.json
node --test --test-concurrency=1 dist/test/application.test.js dist/test/cli.test.js
```

`test/application-child.ts` is **loopback-only** and accepts one action by IPC,
with an empty environment, dummy signing strings, ignored stdout/stderr and a
fixed sanitized failure message. Every application turn starts a new OS process
and waits for its exit before proceeding. Only the synthetic loopback service
survives: run/pause, retain descriptor, admit answer, confirm pending envelope and
unchanged history after process exit, recover, and verify exact persisted output,
one `SIGNAL_RESOLVED`, one `RUN_FINISHED`, immutable history prefix and empty inbox.
The worker neither discovers nor deletes objects. No cleanup success is claimed.

Fresh verification: separate installed strict typecheck **exit 0**; focused tests
**5 passed, 0 failed**, exit 0, **40.340 seconds**. CLI regressions accept valid
JSON padded beyond the former 64 KiB limit, and check successful-operation/failed-close
and failed-operation/failed-close both emit exactly one sanitized error with empty
stdout. Root padding fix and verification exit 0. Commands, logs and exits remain
private under assigned `wave3/scope-r2/` evidence. Prior long recovery replay was
not repeated. No installs, provider commands, external requests, credentials,
Docker, models, agents or later interviews were used in this main verification.

## Meaningful focused verification (previous approved runner increment)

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
