# Native Harness integration progress

This experiment connects published TanStack Harness 0.10.0 to the PostgreSQL
native stores and application authority. It is not wired into the product's
development workflows or selected as the local coordination runtime.

## Qualified components

- PostgreSQL LogStore and SessionIndexStore: upstream conformance and targeted
  lifecycle/concurrency cases.
- Application admission, receiver permits, semantic receiving effects, bounded
  calls, optional explicit aggregate budgets, and durable obligations.
- Actual native question/answer observations and original-conversation recovery
  in a fresh OS process with a fresh receiving permit.
- Independent typed result sealing, supported native `completed/loopStopped`
  settlement, and fresh-process result recovery at three acknowledgment windows.

Latest independent qualification: task `task-16a.12.7.22.10.9.8.3.2`, run
`48cdb3d3`; eight actual-engine/process tests and 48 authority regressions passed,
with full test-inclusive typecheck, four independently validated result seals,
and twelve rejected corrupt variants. These use a scripted provider, not real
inference. Earlier store results are separate retained qualification evidence.

## Remaining host work

Exact native-owner dispatch fencing, complete trusted installed-code/resource
and history validation, production provider bounds and shutdown, interrupt
resolution/continuation, durable distinct caller-child return, protected source
effects, and the remaining fault matrix still require implementation and review.
An old unknown call or native attempt remains due until its own evidence settles
it; a saved result does not prove every obligation is drained.

`provider-driver.ts` is a prepared library entry with no top-level execution or
credential discovery. Its explicit enable flag is not qualification. Real-provider
execution and runtime adoption remain outside the approved component proof.

## Local checks

Run from the experiment directory with existing dependencies:

```sh
pnpm run typecheck
NATIVE_EVIDENCE=/absolute/new/owned-evidence pnpm run test:native:host
NATIVE_EVIDENCE=/absolute/new/owned-store-evidence pnpm run test:native:persistence
NATIVE_EVIDENCE=/absolute/new/owned-authority-evidence pnpm run test:native:authority
```

See [authority qualification guidance](../../../tests/application-authority/README.md)
for outside-directory invocation, fixed suite selection, evidence and cleanup checks.

The isolated runner requires local PostgreSQL binaries (`NATIVE_PG_BIN` can select
them). It retains and stops its owned database. Its free-space default is six
billion bytes; a trusted operator can explicitly set `NATIVE_MIN_FREE_BYTES` for
a bounded qualification. Raw records and databases belong in private evidence
storage, not Git or Actions artifacts.
