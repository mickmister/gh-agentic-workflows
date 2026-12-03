# Workflow telemetry: bounded source qualification

**Not activated, released, or a production format migration.** Source baseline:
`a1082bec08e633f72ff5de56a89ae6e540bd2a56` (checkout matched). This package
adds no scheduler, admission authority, storage discovery, provider mutation,
expiry policy, global MCP registration or runtime/session publication wiring.
Native Spec Kit/Pi continue to own execution. Independent review/test and
exact destination-SHA requalification/delivery belong to the parent workflow;
passing these local tests does not grant any of those approvals or complete .17.

## Reproduce

Node >=22.19; dependencies are exact released versions with npm integrity pins in
this package's lock. No sibling package build or hosted install is required.
The test-only YAML dependency supplies the real producer's `core.ts` import;
that producer's YAML parsing is not exercised. No hosted lock changes are needed.

For a new/untracked flake, snapshot **only** `flake.nix` and `flake.lock` into a
private HOME directory, then enter it for every command (not the entire worktree):

```
setup=$(mktemp -d "$HOME/telemetry-shell.XXXXXX")
cp packages/workflow-telemetry/flake.nix packages/workflow-telemetry/flake.lock "$setup/"
nix develop "path:$setup" --no-update-lock-file --command npm --prefix packages/workflow-telemetry ci --ignore-scripts
nix develop "path:$setup" --no-update-lock-file --command npm --prefix packages/workflow-telemetry run check
nix develop "path:$setup" --no-update-lock-file --command npm --prefix packages/workflow-telemetry test
nix develop "path:$setup" --no-update-lock-file --command npm --prefix packages/workflow-telemetry run qualify:pack
rm -rf "$setup"
```

The shell reuses the repository's existing nixpkgs pin/lock, scoped to Node.
Build output and node_modules are ignored. Packed-consumer test creates and
removes its own private-HOME installation. It installs an actual tarball, runs
queries against shipped JS, imports all exports and browser-bundles the portable
entry. It does not copy sibling libraries into the published product.

## Inventory and existing timing semantics

* `.github/qrspi-hosted/execution.ts`: sole found OTLP writer. `ExecutionEvidence`
  emits one private OTLP JSON span per completed observed host/tool/session span
  via injected `privateWrite(suffix,value)`. Resources include execution/workspace/
  process/thread identities. Scope contains instrumentation name/version. Span
  attributes retain original session/parent/source/tool IDs; parentSpanId is the
  producer's SHA-derived session ID, **not a reversible full native ID**.
  Do not manufacture absent parent/session/source attributes.
* `begin()` records millisecond wall clock as decimal nanoseconds. It does not
  provide sub-millisecond accuracy. `qrspi.duration_ms` is monotonic elapsed
  before completion-event flush; OTLP end-time is captured **after** that flush.
  End minus start includes flush time and is not interchangeable with duration.
  Nested durations are not additive. No provider model/cache/billing spans are
  produced. An absent metric remains absent; a reported zero remains zero.
* `live-session.ts`: `observePi` tails native event spools into execution chunks;
  this is not another OTLP producer. `announceLive` emits locator/terminal JSON.
  Native stdout, transcripts, session archives and error chunks are **not**
  accepted by `normalize`; none go into Documents or into fabricated spans.
* Retained readers: `analyze-execution.ts` lists fixed JSON paths, validates trace,
  summarizes chunks and OTLP (and currently converts span differences to Number).
  Its native usage counters initialize to zero, billing remains null.
  `development-inspect.ts` validates execution/resource binding and event sequence,
  counts spans and pending operations. `assess-run.ts` consumes those summaries;
  `analyze-native.ts` reports native evidence separately, not decoded OTel.
  These readers are unchanged, including their historical limitations.

## Schema 1 and precision

Actual Parquet (`hyparquet-writer`), not JSON disguised as Parquet. Ten explicit
UTF8 columns: traceId, spanId, parentSpanId, name, startTimeUnixNano,
endTimeUnixNano, span, resource, scope, provenance. Decimal nanoseconds are
strings (uint64 checked); OTLP intValue is a checked decimal string, never
converted through Number. The four structured columns are JSON strings **inside
real Parquet columns**, decoded to serializable typed objects by queries. This
retains heterogeneous AnyValue tags, nested attributes, events, links, status,
resource/instrumentation metadata and schema URLs without flattening away types.
Forward span/resource/scope fields are preserved; numeric unsafe integers,
non-JSON values, excessive depth and invalid known fields are rejected. This
cannot repair precision already lost upstream. No cost estimation is performed;
future inferred cost must be separately labeled, never replace measured cost.

Parquet key-value metadata and manifest schemaVersion must both be 1. Physical
schema is checked. New optional metadata fields round-trip without a migration;
incompatible versions/columns require an explicit reader/version release.
Missing parentSpanId's projected string is empty; the full span preserves field
absence. Selection of `span` returns only span evidence, not native transcripts.

A manifest binds trusted run/dataset/execution/source provenance, coverage,
SHA-256, byte size, row count and SHA-256 per 1KiB block. Host must retain manifests
immutably and authorize their association with objects. Whole hash supports
upload verification; block hashes authenticate each partial read without a
whole-object download. Hashes prove content identity, not producer completeness.
Complete requires explicit expected=observed and producer-settled; zero-row
complete differs from missing and partial/open-tail. The real producer witness
honestly reports partial: it cannot establish whole-run terminal coverage.

## Integration seams (future coordinated release)

Trusted Node hosts construct `createProducerBinding(provenance, io, signal)` from
`/node`. `io.create(ref,bytes,signal)` receives only already encoded/bounded
Parquet bytes and must perform scoped private immutable/create-only upload with
readback/hash verification before acknowledging. There is **no** default S3
adapter, credential discovery or configurable raw-key argument.

At the existing `ExecutionEvidence` constructor's privateWrite callback, trusted
code would route **only** `spans/*.json` OTLP values through `persist`; chunk and
native persistence stays with its owner. Test `producer.test.mjs` executes that
real source seam unchanged, copying only its four runtime modules to HOME so
YAML resolves from this owned lock. This is qualification, not a monkey patch or
shipped operational source dependency. Production wiring is deliberately absent.
Each persist call is an immediate bounded flush (no background buffer). Busy,
closed, over-budget and failed bindings reject subsequent calls. Late data before
close is a new immutable batch; after close it must use a separately authorized
dataset, never silently rewrite the old one. Upload failure latches; a failed or
aborted PUT is not a success receipt or permission to retry uncertain effects.

Portable `createQueryService(binding)` takes trusted `resolve(actor,run,dataset,
signal)` and `read(ref,start,endExclusive,signal)`. Resolve must authorize actor
and both selectors **before storage access**, return an immutable trusted manifest,
and read must be restricted to that resolved reference's object/version. Agents
supply no bucket, prefix, key, URL, credentials, SQL or executable expressions.
The fixture enforces actor/run/dataset denial before read. Production hosts must
supply their own authorized storage capabilities; do not trust manifests returned
by pages/results. Service checks manifest selectors, hashes, lengths, schema,
row/object/range/scan/result/call/concurrency bounds and cancellation.

`/definitions` exports `definitions`, `TelemetryInvocation`, `invoke`: Devframe
query `workflow_telemetry_query`, one strict Zod input/output contract and handler.
A CLI/MCP/Pi/codemode host projects this definition and binds actor/callId/signal
and `query` to the same service; callers need only structured arguments, not SDK
scripts. Parity tests exercise service and collector handler. No adapters or global
registration are activated here. **Devframe 1.4.0 imports node:crypto**; therefore
this definition/collector entry is host-side. The main export is portable
contract/query code, browser-bundled without Node shims. Browser activation and
coordinated workflow-tools integration remain with their owners.

## Bounds, evidence and open acceptance

64 rows / 128KiB input per batch, 256KiB encoded object, 16 immediate batches,
5s per persist/query, two concurrent queries, at most 16 concurrent range slices,
16KiB logical slice / 1KiB physical authenticated range, 1MiB total read, 256
physical range calls, 64KiB returned rows. Queries scan at most 64 rows; predicates
are applied after bounded column reads (not claimed row-group predicate pushdown).
No stress/corpus campaigns. Uncompressed owned writer avoids decompression bombs
for produced objects. Storage manifests and read adapters are trusted, not a
parser sandbox for arbitrary adversarial Parquet. Synchronous encode/decode cannot
be preempted mid-instruction; sizes bound work, signals checked at async boundaries.
Adapters must honor cancellation; Promise races bound caller latency but cannot
stop an uncooperative adapter or establish remote rollback.

Tests cover real producer/parent linkage, nanoseconds beyond JS-safe integers,
heterogeneous attributes, optional-field evolution, empty/missing/partial/late,
version/shape rejection, bad integers, corruption/truncation, cross-scope denial,
transport/upload errors, pre/mid-flight abort, concurrency/row/batch/query limits,
packed exports and browser portability. Tiny fixture logs separate encoded/uploaded
bytes and calls from range bytes/calls/query elapsed. Query elapsed begins before
authorization/resolve and ends after bounded decode/filter; it is not execution
duration or provider latency. In-memory upload bytes are actual callback bytes,
not live provider receipts. Performance varies; no production latency claim.

**No approved scoped storage was supplied: live private-provider upload/readback,
policy isolation and version/immutable enforcement remain OPEN.** No bucket policy,
expiry, keys or credentials were inspected/modified. Browser runtime execution,
global service activation, fresh-runner qualification and release are not claimed.

Historical JSON remains authoritative for existing consumers. Before any migration,
coordinate a versioned manifest locator and reader capability with consumer owners,
qualify summary/coverage parity on a tiny authorized run, then explicitly cut over
new writes and retain the legacy read-only JSON path for old runs. Do not rewrite
history, remove native archives, switch existing producers now, or establish
permanent dual production writes. New format coverage cannot imply old JSON
history was migrated. Native archives stay private and outside Documents.
