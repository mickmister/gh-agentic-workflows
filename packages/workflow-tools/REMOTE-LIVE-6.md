# Live-6: bounded 520/524 inference recovery and admission timings

Base: `f87b44ca526cb2f5dcd498aafb1713efa3d04d55`. Exact committed source/tree and binary range hashes are supplied in the final handoff response (avoids self-referential commit identifiers). Source ownership remained this worktree only; no application edits, installs, inference calls, operational mutation, dispatch, historical-record edits or pushes.

## Recovery correction

`inference-retry.ts:retryableHttpStatus` centralizes 408/429/500/502/503/504/**520/524**/529. Both `transientFailure` and the actual extension's Retry-After hook now use it. Explicit outer HTTP status still overrides nested status/overload/auth text; Pi's broader text classifier is not imported into production authorization of retries. Explicit owner_action_required and account billing/quota-limit markers are terminal even in a gateway response; auth_unavailable alone is not owner-action evidence. 401/403/input/payment errors remain terminal. No trusted ceiling, cancellation, scoped persistent state, restore policy, budget or native session orchestration changed.

The actual receiver 49930923630 failed on HTTP520 before writes with a blocked/not-retryable ledger. This source fixes future classification; it **does not** rewrite or reset that old execution.

## Local deterministic integration proof

New `inference-retry-session.test.ts` resolves the actual installed Pi1.5.2 pi-ai retry loop via the pinned coding-agent dependency and composes it with the actual extension hooks and scoped disk state, using deterministic in-process provider responses. This is not a mock replacement of the production classifier or extension. Same-session 520/524 failure→next-request success is demonstrated, including actual Retry-After floor, recovered/reset durable state, bounded exhaustion, oversized Retry-After refusal, and 401/403/400/billing/owner-action negatives preventing any second provider call. Pi's broad classifier may select another attempt for terminal text, but the actual extension blocks that call before the provider runs. Existing extension/state/gate tests additionally exercise cancellation, restored quiet-request deadline abort, process termination, tightened persistent allowance, malformed/corrupt state and clock rollback.

This is a lightweight **retry-loop/extension session harness**, not a full createAgentSession/Spec Kit invocation, transport/network proof, or live inference result. Full network-native tests were deliberately not run under the assigned constraint. No live provider was contacted. Initial test harness module-resolution failures and a mistaken expectation that Pi retries billing were corrected; final combined run is fully passing, not blanket skipped.

Actual verification (Node22.23.5 local):

- `vd-disposable run node --experimental-strip-types --test packages/workflow-runtime/test/inference-retry{,-state,-extension,-session}.test.ts packages/workflow-runtime/test/remote-runtime.test.ts`: **22/22 passed, 0 skipped**, `/tmp/remote25-live6-focused.log`.
- Explicit shared pnpm store/cache: lint **367 files**, runtime type-aware/type checks **306 files**, both passed, `/tmp/remote25-live6-check.log`.
- Fixtures cleaned in finally blocks; test process TMPDIR managed by vd-disposable. No heavy/native repeat or dependency install.
- Parent→commit and deployed8273f9f→commit whitespace checks after commit; exact identities accompany final response.

## Secret-free admission timings

`remote-actions.ts:admitActions` logs compact `{admissionPhase,durationMs,ok}` on completion/failure at existing awaited seams: authenticated discovery (each existing revalidation), GitHub resolve/authorize, S3 persistence/readback, dispatch. Only fixed labels, monotonic elapsed milliseconds and boolean outcome: no payload/error/URL/token/config/identifier. No caching, optimization, request retries, extra network requests or changed sequencing. Controlled production admission test verifies all six labels and exact secret-free schema; existing duplicate/uncertain dispatch behavior still passes. These durations can overlap (resolve includes discovery), are seam timings rather than disjoint accounting, and failed operations retain normal uncertain-effect semantics. No live performance improvement claimed.

## Parent operations and immutable linked recovery

Parent owns independent Astra review, integration, immediate publication of reviewed commits, and operational policy runtime repin. After approval/publication, update the existing account policy runtime commit to the **exact reviewed immutable new commit** (and any separately required catalog/source pin through the existing reviewed mechanism), preserving account/storage/model/source bounds and all historical records. Verify deployed admission/receiver source and immutable runtime selection agree. Existing admitted specifications remain frozen; changing defaults must not retarget them. Do not reset old execution `d6dfca39961348db65ab78bd9c637f5133e84f10fff094de2319012cefb74641` or its blocked ledger.

Human response `9c624f3c25cce68118f290c6ff8286e0a90377aa` at document snapshot `d5ee22bb1371abfe8195461289c9f86aee51bbd9` validates request26f247/form59af; actor github:6913320 chose probe_then_one_fresh_attempt without changing code permissions. Parent reports its exactly-one same-connection/model probe at 2026-12-17T01:29:51Z returned HTTP200 exact OK. These are supplied authority/evidence references, not new worker probes. Parent may use that authority for **one new linked occurrence** only after source qualification; retain exact linkage to failed execution and human response in the authorized task/context, reread authenticated attachment/witness before first admission, and preserve the new exact envelope. No generic permission to generate further occurrences or replay an uncertain contribution is granted. On ambiguous new admission use same-envelope inspect/read-only reconciliation, never another key.

No need to repeat the unchanged literal-application baseline solely for these retry/timing changes. Fresh contribution still requires actual pinned receiver/native execution, bounded allowed app repair and both feature tests, real source/browser checks, exact independent integrated-vector review and conservatively fenced Git delivery plus final evidence assessment. No contribution success, live recovery or publication acceptance is claimed here. Stale-journal/resume, Parquet, goals and browser/application implementation remain outside this increment. Parent manages hosted review publication referencing this exact committed source; worker has no packet/operational publication authority.
