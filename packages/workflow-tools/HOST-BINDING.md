# Candidate host binding — task-16a.12.7.3 / browser follow-on .8

This is inactive source, not a release or cutover. Base inspected:
`a1082bec08e633f72ff5de56a89ae6e540bd2a56` (no starting drift).
No live workflow was dispatched and no credentials were discovered or read.

## Shared installation contract

A trusted Node host authenticates the connection, selects ONE installation scope,
workspace, deployment/resource closure and runtime release, and constructs:

1. `createR2ExecutionRecords` with configured R2 endpoint, bucket, credentials and
   an installation scope shared across placements. Records live exclusively under
   `executions/<scope>/`; existing private workflow records are not migrated.
2. `loadInstalledActionsBinding` with an already qualified clean runtime checkout,
   exact release SHA, provider actor ID, explicit authenticated API transport and
   trusted workspace context. Never pass a checkout path from model arguments.
3. `createConfiguredHostContextFactory` with pinned deployment config/read transport,
   frozen source provenance, the execution binding and conditional records. The
   read transport must enforce deployment byte bounds during transport, not after
   buffering. `SourceGitResolver` can supply the frozen complete source vector;
   no review/develop graph-ID dispatch is added here.
4. Pass that SAME context factory to `createPiTools`, `createMcpServer`, or call
   `invoke` / `cli.call` with its invocation context. Node backend modules are not
   dependencies of the portable adapters.

`authorize` is mandatory and checks current grants/revocation per call. The factory
also enforces bound workspace and actor ownership of handles. It does not infer
methodology approval from actor identity, provider completion or stored results.
Only expose configured methods. Continue/author/publish/onboard remain unbound,
not success-shaped stubs. Browser follow-on .8 must forward authenticated flat
Devframe calls to this host, retain intent keys across reconnects, and pin the
released package/runtime/definition versions. Do not send R2/GitHub credentials,
privileged context factories or executable installation paths into the page.
No public operation switch, local browser scheduler or legacy fallback is needed.

## Conditional authority and recovery

S3 SDK is exactly `3.922.0`. `If-None-Match: *` reserves the actor/workspace/key;
`If-Match` uses opaque provider ETags for replacement. Every replacement changes
a UUID generation even if the logical value is equal. Identity/digest fields are
checked on reads; record reads stream at most 256000 bytes. SDK write retries are
disabled in the configured client. HTTP 412 alone means conflict; 403, 409, missing
ETag, malformed content and transport errors fail closed. This is NOT
PrivateStore's check-before-PUT protocol, and GitHub concurrency is not the CAS.
No record listing, expiry, deletion or elapsed-time takeover exists.

The normalized resolved request (including runtime/definition/source/policies)
is part of the digest. Stable actor/workspace/key returns the retained handle;
changed inputs or pins conflict. Use the same installation scope in all placements.
Different scopes are deliberately different authorities; no global uniqueness is
claimed across misconfigured installations.

Only the successful create caller may mark attempted and dispatch. `known-unsent`
is durable before that fence; `attempted` is durable before provider invocation;
acknowledged is persisted after a valid acknowledgement. A crash at ANY point
between creation and dispatch may permanently sacrifice liveness. Another caller
MUST NOT take over even a known-unsent record. Reconcile exact request identity
through status; absent/ambiguous provider evidence remains uncertain. Recovery
that creates another intent requires separate operator investigation/authority,
not an automatic retry/key rotation. Provider exactly-once delivery is NOT promised.

Concurrent observers use CAS and can receive stale-version errors: reload and
observe again, never dispatch. Wait timeout/abort only bounds observation; it
cannot cancel the provider. Cancellation intent is retained before requesting it,
and is not confirmed cancellation. A lost cancellation acknowledgement is not
replayed automatically. A canceled state requires provider observation.
Evidence reports mechanical phase and cancellation intent, never approvals.

## Readiness and remaining integration limits

This candidate binds real source-owned Actions provider launch/status/cancel and
its request normalization/validation; Spec Kit remains the only graph scheduler.
The provider factory extraction preserves the old `actionsHost` API. Strict
observations retain provider repository/run ID/attempt, and terminal success still
requires source-owned workflow observation checks.

The repaired request carries an explicit installed runtime pin independently from
its workflow definition pin. Actions dispatch/ref/head correlation is against the
runtime; catalog and native YAML reads use the definition repository and commit.
The Actions entry authenticates the runtime checkout before installs. The maintained
host reads the pinned definition and declared opaque resources, validates with AJV,
and invokes only a regular Git-owned installed binding. moduleSource: runtime
is an explicit execution boundary, not permission to import candidate code. Native
Spec Kit YAML/steps remain workflow-owned and are passed unchanged to the binding.
The three existing catalog entries declare this boundary and their empty opaque
resource lists; implementation modules remain installed runtime resources.
Additional opaque leaves are passed to the installed binding, not executed by the
loader. Definition-local executable modules are deliberately unsupported in split
execution. The loader still supports reading their closure for inspection.

The complete frozen source vector is normalized by member for admission identity,
translated losslessly into the native request (including optional comparison bases),
and checked against source-shaped workflow inputs and selected assignment bases.
Development/review bindings pass it to the maintained workspace materializer, which
requires exact membership/repository agreement with the authorized manifest and
fetches every frozen commit rather than refreshing branches. A contradictory base
or candidate is rejected before source use. Comparison bases are not execution
heads. Unchanged dependencies are mandatory members, not omitted context.
Legacy native requests without an explicit runtime pin retain their existing API;
the configured shared binding always uses the explicit split/provenance contract.

Known provider receipts are translated back to exact repository/run/attempt/URL
for direct lookup and cancellation, independent of the bounded discovery window.
Unknown runs still use bounded discovery; missing/ambiguous results remain uncertain
and cannot be canceled. Actor, runtime head, branch, event, exact run and attempt
must agree. Rerun attempts are denied, including an unobserved attempt greater than
one. Provider identity cannot be rewritten by a later observation.

The shared-call tests use the released S3 SDK over a small local HTTP transport
fixture, actual Devframe invocation, CLI function, Pi tool execute, official MCP
HTTP handler and the source Actions provider over deterministic API responses.
They are NOT live R2, Actions dispatch, hosted browser or fresh-runner qualification.
No approved live R2 fixture credentials were supplied. Three independent source
reviews, tester qualification, repaired candidate freezing/publication, integrated-SHA
requalification, release and verified automatic delivery remain parent-owned work.
The canonical private plan locator was not available as a pinned workspace file;
the supplied task text is the available scope, not proof of its stored revision.

## Reproduce bounded checks

Copy ONLY `dev/flake.nix` and `dev/flake.lock` into a disposable private HOME
directory, then enter `nix develop path:<that-directory>#default
--no-update-lock-file --command ...`. Never snapshot the workspace into Nix.
The shell pins the repository's existing nixpkgs revision, Node 22 and ripgrep.
From the repository root:

- `cd packages/workflow-tools && npm ci --ignore-scripts --no-audit --no-fund`
- In that package: `npm run check`, `npm test`, `npm run bundle` (192 MiB V8,
  sequential fixtures). Browser bundles must have zero external imports.
- Install existing hosted dependencies with `npm ci --ignore-scripts --no-audit
  --no-fund` under `.github/qrspi-hosted`.
- Reuse existing pinned native setup: `uv sync --project .github/qrspi-spec-kit
  --frozen --python 3.12.16 --no-dev` (CI uses uv 0.13.7).
- Under `.github/qrspi-hosted`, run `node --max-old-space-size=192
  --experimental-strip-types --test --test-concurrency=1 workflow-actions.test.ts
  workflow-native.test.ts workflow-operation.test.ts`.

The native tests use synthetic inference/MCP fixtures and pinned Spec Kit; no live
model delegation. An initial runtime run failed without `.venv/bin/specify`; after
reproducing the existing frozen uv setup, all 16 runtime checks passed.
Nix does not cache npm/uv mutable outputs or confer provider acceptance.

## Repair evidence (local, not delivery)

The exact unaccepted e35bd04f33062d8fc189748793c542dae0adab23 patch was fetched
read-only and applied cleanly on a1082bec08e633f72ff5de56a89ae6e540bd2a56 before
repair. Original rejects/failures and invocation records were not modified. No
commit, push, workflow dispatch, release or production activation was performed.

Configured witnesses use the actual repository catalog/YAML, a private-HOME Git
snapshot of maintained installed validator/provider code, the installation loader,
CLI/Pi/MCP adapters and a deterministic API transport. Runtime, definition and source
repositories/commits differ; input/source disagreement and invalid AJV input fail
before admission. Fresh contexts retain exact provider identity with history scans
forbidden; stale attempts and actor mismatch fail closed. Separate impacted executor
and materializer tests exercise pinned resource reads and moved dependency branches.
These fixtures are not a qualified published release or live provider acceptance.

Checks: 46 package tests (the original 45 retained), package/host TypeScript checks,
19 focused native/Actions/operation/host/provenance tests (original 16 retained),
and both portable bundles with zero external imports. Frozen uv 0.13.7 / Python
3.12.16 setup was used for the maintained Spec Kit subprocess tests. Dependencies
were installed once per package with their existing locks. Actual latest destination
merged-SHA requalification and three independent reviews plus tester remain required
parent work; no delivery or browser readiness is inferred from local results.
