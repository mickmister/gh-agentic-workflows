# Candidate shared host binding (inactive; not a release)

## Exact source and authority

Assigned destination: `9684439f8b1c51e6fbd0c6dd375883548808ecb9`.
Fetched retained **rejected** candidate
`68f68c1c5b73dee4df1c1056d1f5f37871fa6c90` from
`agentic/df-binding-fix-20261203-949f5910-r2/c1-implementer`.
Applied its scoped diff from `a1082bec08e633f72ff5de56a89ae6e540bd2a56`
over the assigned base, then repaired it. The assigned parser, inference retry
policy, historical rejects and other worktrees were not modified. This is a
reconstruction of early-validation requirements, not a cherry-pick of unseen
local validation work. No commit, publication, delegation or activation occurred.

Spec Kit remains the scheduler. Native YAML retains six repair cycles, three
integration rounds and the enclosing runtime deadline. Neither provider success
nor an uploaded diagnostic grants methodology acceptance. Continuation remains
explicitly unavailable; no workflow_continue approval implementation is supplied.

## Trusted installation contract

Authenticate each connection and check current grants/revocation on every call.
Construct ONE `createR2ExecutionRecords` installation scope, an installed
`loadInstalledActionsBinding` with exact qualified checkout/release and explicit
API transport, and `createConfiguredHostContextFactory` with pinned deployment
reads and the complete frozen source vector. Use that same context for Devframe,
CLI, Pi and MCP. Never expose credentials, checkout paths or factories to the page.

Conditional R2 SDK `3.922.0` records, not PrivateStore's check-before-PUT and not
GitHub concurrency, own shared admission. Create uses If-None-Match, replacements
use opaque If-Match ETags and new UUID generations. SDK writes have one attempt.
Only HTTP 412 is a conflict; permission/transport/missing-ETag failures fail closed.
The create winner alone may cross the attempted fence. No takeover, expiry,
delete, automatic key rotation or redispatch exists. Lost acknowledgements can
sacrifice liveness. Equal intent returns the same handle; changed input or pins
conflict. Retained provider repository/run/attempt enables direct status/cancel
without history pagination. Cancellation intent is not confirmed cancellation.
The configured development binding bypasses legacy process admission; legacy
standalone invocation retains its existing process admission. PrivateStore remains
an evidence store, never proof of atomic CAS or shared exactly-once delivery.

Runtime, definition, source heads, comparison bases and provider identities remain
separate. Source-shaped inputs must agree with admitted heads; top-level
baseCommit and source-shaped base agree with the selected admitted comparison
base. Missing admitted bases cannot attest explicit comparisons. Assignment's
legacy baseCommit denotes its execution head, not the review comparison base.
Dependency bases survive frozenMembers and are fetched along with every head.
Trusted source `repo` is an alias, not a filesystem path. Optional `checkout`
explicitly maps it to the authorized manifest path; omission requires exact alias
and path equality. Mapping participates in source-vector identity and admission.
Dotted/nested checkout validation is unchanged. The native member alias stays a
bounded identifier; slash-containing checkout paths belong in `checkout`.

Developer-owned x-host inputSchema declarations now contain complete nested
legacy and standalone assignment schemas. Validation occurs before admission or
POST; process accepts 1..40 lowercase alphanumeric/hyphen characters with an
alphanumeric start. Errors report bounded schema fields/constraints, not supplied
values. This is not a browser-owned copied schema. Public tool schemas remain
minimal and unchanged.

**Unfinished ergonomic contract:** workflow_run itself is flat
`{workspace,key,workflow,input}`, but the maintained development/review YAML still
requires a legacy-shaped `input.assignment` (process/thread/schemaVersion).
Host-owned ergonomic identity/default derivation is not implemented. Do not claim
that the acceptance criterion removing this caller burden is complete.

## Declared resources

Pinned split definitions declare bounded opaque leaves via x-portable.files.
Installed development/review bindings now forward these through development-main
and development-run into the real Spec Kit execution directory, preserving their
declared relative paths. No importing candidate modules or executable resource
fallback is allowed. Files are count/byte/path checked and created exclusively.
A real pinned Spec Kit shell test consumes distinctive resource bytes; this is
not an inference or production development-graph witness. The existing configured
executor witness still uses a bounded maintained Git runtime snapshot and API
fixture, not a live deployed provider.

## Command diagnostics handoff to browser lane C

Read-only source inspected: github-ultimate candidate
`7b67a98acf23e6656ddde1d1e6c24a2958f6a4dd`, notably
cli/browser/private-upload.ts and tests/browser-support/{capture,reporter}.ts.
Its publisher recursively walks arbitrary files and merges worker identities;
that is **not** a suitable trusted finalized manifest contract. This candidate
therefore defines an explicit new integration contract, not a claim that those
browser bytes already emit it:

- At command checkout root, `.command-diagnostics/manifest.json` contains
  `{schemaVersion:1,finalized:true,files:[{path,sha256,size,test,retry}]}`.
- Paths start `.command-diagnostics/`, are bounded relative regular files and do
  not name the manifest itself. No URLs, storage prefixes or command/session
  claims are accepted. SHA256 is lowercase hex. Retry is an integer 0..100;
  test is a bounded reporter test identifier (claimed browser identity, not an
  independently authenticated test verdict).
- Limits: 64000-byte manifest, 64 unique files, 8 MB each, 16 MB total, 30 seconds
  and enclosing cancellation. Validate/snapshot the entire closure before upload.
- source.command automatically calls its trusted finalizer after nonzero or
  terminated commands. Development supplies actual command/session/cycle/source
  and category, and a host-side private-store uploader with cancellation. Worker
  subprocess environment still excludes S3 credentials. Upload health is separate
  from exit code/verdict; missing, failed and canceled uploads do not turn tests
  green or authorize replay. Receipts stay private with retained command evidence.
- Storage uses content-hashed private JSON objects containing bounded base64 bytes
  plus host identity. No Actions artifacts, expiry policy or model-remembered
  upload step. Test/retry labels come from the validated finalized reporter data;
  command/session/cycle/source/category are injected by the host.

Browser lane C must implement/adapt this finalized manifest and demonstrate actual
cross-repository consumption. That integration and live private-upload grants were
not available here; do not describe a local upload callback fixture as S3 evidence.
The command boundary is cooperative execution, not hostile-shell isolation.

## Candidate exports and reproduction

Package remains private 0.0.0. Exported portable Pi/MCP bundles are built by
`npm run bundle`; Node installation entry points expose host, node-runtime,
r2-records, contracts and deployment TypeScript. Node 22.19+ type stripping is
required for the source Node entry points. `npm pack --dry-run --json` checks the
candidate file set; no npm release/version is invented. Lane E owns accepted
package publication and pinning.

Copy ONLY dev/flake.nix and dev/flake.lock to a private HOME directory, then run
`nix develop path:<bounded-directory>#default --no-update-lock-file --command ...`.
The declaration reuses repository nixpkgs b6018f87da91d19d0ab4cf979885689b469cdd41.
Run npm ci --ignore-scripts --no-audit --no-fund separately in workflow-tools and
.github/qrspi-hosted. Native setup uses existing uv 0.13.7 with
`uv sync --project .github/qrspi-spec-kit --frozen --python 3.12.16 --no-dev`.
Nix does not cache npm/uv outputs or test verdicts. No host trust changes required.

Required local checks exercised with finite positive command deadlines:

- workflow-tools npm run check (2048 MiB V8), npm test: 46/46;
- npm run bundle: Pi and MCP browser outputs, zero external imports;
- npm pack --dry-run --json;
- hosted npm run check (2048 MiB V8);
- node --max-old-space-size=1024 --experimental-strip-types --test
  --test-concurrency=1 workflow-actions.test.ts workflow-native.test.ts
  workflow-operation.test.ts workflow-host.test.ts workflow-provenance.test.ts
  workflow-resources.test.ts command-diagnostics.test.ts: 22/22.

Configured tests assert invalid 0/41/44-character process values and malformed
nested fields cause zero admissions/POSTs; 1/40 and legacy assignment validate.
Real Git tests cover moved heads, alias mappings and fetched dependency bases.
Configured runtime and real-Git resolver are currently separate fixtures, not one
full Git-source-to-configured-native execution witness. R2 transport tests use the
real SDK against local HTTP conditional storage, not live R2 qualification.
Three independent reviewers/tester, exact candidate preservation, accepted merged
latest-destination requalification and configured non-force delivery remain parent
work. No live R2, browser, Actions dispatch or fresh-runner acceptance is claimed.

Additional checks: source-access, development-delivery and development-integration
passed 16/16 in a separate 90-second command. A broader command including
`development.test.ts` exceeded its intentional 180-second deadline after 18
subtests had passed and a model compatibility warning appeared. That suite is
**not passed**; its remaining native development execution needs investigation.
No clean full development-suite verdict is inferred from the focused successes.
`git diff --check` passed. Generated dependencies/bundles are ignored; disposable
patches, Nix snapshots and test logs were retained only under private HOME.
