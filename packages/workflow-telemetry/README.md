# Workflow telemetry: bounded source qualification

**Not activated, released, or a production format migration.** Source baseline:
`414af83d3fd6245a0c04ff17ef32fcc44e5ce196` (assigned checkout matched).
Deliberately restored the complete package from rejected candidate
`8450f4973f82707a1ea06b38caab61c446980e75` (parent
`a1082bec08e633f72ff5de56a89ae6e540bd2a56`) and repaired it, rather than
reconstructing it. The old candidate diff contains only this package. No old
workflow effects, approval, publication or delivery are recovered here. Current
last-closing-brace terminal parser and housekeeping are unchanged. This package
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
nix develop "path:$setup" --no-update-lock-file --command npm --prefix packages/workflow-telemetry run build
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
dataset, never silently rewrite the old one. An explicit boolean failure state retains even undefined/null/false/0/empty-string
errors (`failureReason()` distinguishes them from no failure). Close during an
active flush throws; cancellation/deadline settles the pending promise, with no
success receipt. Close returns acknowledged batches only, not proof of remote
rollback or completeness. Upload failure latches; a failed or
aborted PUT is not a success receipt or permission to retry uncertain effects.

### Immutable dataset selection (source API repair)

Batch `Manifest` remains an object-level contract; it is **not** a dataset result.
`createDatasetSnapshot(provenance, batches, coverage)` creates a deeply frozen
`DatasetSnapshot`: ordered selection of at most 16 batch manifests, dataset-wide
coverage, exact provenance, and SHA-256 identity over schema-normalized JSON body.
All batch provenance must equal snapshot provenance. Batch order is stable and
queries concatenate in that order (then apply filters/limit); no deduplication of
span IDs or identical content is invented. Each occurrence is an asserted batch.
Trusted storage must authorize that sequence and avoid accidental duplicate batch
publication; hashes are integrity, not independent authority or completeness.

Producer `snapshot(coverage)` captures all acknowledged batches so far, without
closing; subsequent persists yield a new explicit snapshot and never change an
earlier pin. Caller mutations to returned batch manifests cannot change retained
producer selections. `close()` does not automatically declare completeness.
Dataset coverage must be explicitly supplied by its trusted owner: observed is
the sum of selected batches; complete additionally requires expected=observed,
producer-settled and no missing batch. A partial batch may be included in a later
explicitly settled dataset, but never automatically promotes it. A failed producer
cannot assert complete. Missing data is represented by missing batch manifests
and partial dataset coverage (expected may be known or null), or an empty missing
snapshot. Hash identity covers coverage too. The bounded selected snapshot is the
coverage universe: later batches are outside earlier pins, not silently omitted
from a result claiming the latest dataset. Whole-run completeness still requires
an external justified expected count/settlement, not merely successful uploads.

Portable `createQueryService(binding)` takes trusted
`resolve(actor,run,dataset,signal,snapshot?)` and
`read(ref,start,endExclusive,signal)`. **Resolve must authorize actor AND both
selectors AND the optional pin before any range/storage access.** Undefined pin
selects the latest authorized snapshot atomically at resolution time; explicit
`query.snapshot` selects that immutable snapshot only. The service validates
snapshot identity, selected batch schemas, provenance and requested pin before
range reads. It does not treat knowledge of a hash as access permission. Storage
must retain earlier authorized pins independently; there is no storage adapter,
mutable latest pointer implementation or discovery/scheduler added here.

The service queries **every** selected object, even after row limit is reached,
under shared cumulative budgets; failure of any selected object rejects the query
rather than returning apparent full coverage. Output `snapshot` carries the exact
ordered references/provenance/coverage used. `reference` remains a compatibility
convenience for a one-batch selection only, null for zero/multiple batches; never
use it as the dataset identity. Coverage describes selected evidence, not the
number of rows returned by projection/filter/limit. Dataset observed may reach
1024, while at most 64 rows are returned. Results contain no storage credentials.

Read must be restricted to selected reference objects/versions. Agents supply no
bucket, prefix, key, URL, credentials, SQL or executable expressions. Production
hosts must supply their own authorized storage capabilities; do not trust
manifests returned by pages/results. The intentional source API change requires
hosts to return `DatasetSnapshot`, not silently wrap one arbitrary latest batch.
Existing production JSON consumers are not wired to this API and remain unchanged.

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
4MiB aggregate selected object bytes, 5s per persist/query, two concurrent queries,
at most 16 concurrent logical slices. Each logical read may span the entire
256KiB object (Parquet column chunks are not capped by writer pageSize). Logical
allocation/work is separately limited to 16MiB cumulative and 1024 calls across
all selected batches, including repeated and overlapping requests. Reads are
subdivided into aligned 1KiB physical blocks, length/hash authenticated before
use. Query-local per-object promise caches deduplicate repeated/aligned reads,
including concurrent reads; at most 256KiB authenticated blocks are retained for
the current object plus bounded decoder/output buffers. No cross-query cache.
At most 4MiB physical bytes / 4096 calls across all batches; counters reserve
before dispatch, so concurrent calls cannot overspend. Failed reads are not
retried. Logical byte/call counters honestly count repeats even when cached.
Query failure aborts sibling reads with its own controller, not the caller's.
64KiB returned **row JSON** (snapshot/reference/metrics have separate bounded
schemas, not included in that row budget). Queries scan at most 1024 selected
rows; predicates apply after bounded column reads, not claimed row-group pushdown.
Trusted hosts can only tighten read/logical/call/result/deadline limits through
the service's second argument, or object/deadline limits through the producer's
fourth argument; these controls are not caller input. Tests exercise independently
tightened caps with tiny fixtures instead of allocating enormous fake data.
No stress/corpus campaigns. Uncompressed owned writer avoids decompression bombs
for produced objects. Storage manifests and read adapters are trusted, not a
parser sandbox for arbitrary adversarial Parquet. Synchronous encode/decode cannot
be preempted mid-instruction; sizes bound work, signals checked at async boundaries.
Adapters must honor cancellation; Promise races bound caller latency but cannot
stop an uncooperative adapter or establish remote rollback.

Maintained and clean packed-consumer regressions assert the 20,279-byte OTLP /
21,884-byte Parquet shape with a 20,000-character attribute, plus 48 rows of
nested attributes (101,548 input bytes, 104,990 encoded bytes). These are
synthetic actual-byte reproductions, not the unavailable old tester payload.
Tests cover two real producer batches/parent linkage and immutable earlier/latest
selection, missing batch coverage, all falsy upload errors and stalled deadlines, nanoseconds beyond JS-safe integers,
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

## Qualification boundaries

Local required commands: owned `npm ci --ignore-scripts`, `check`, `build`,
`test`, and `qualify:pack` in the pinned bounded shell above. `test` includes the
unchanged current-base ExecutionEvidence injected-producer witness and actual
clean packed-consumer execution, types and browser bundling. The packed consumer
reuses the maintained byte/budget/cancellation regressions against shipped JS.
No historical native transcripts or old reviewer/tester artifacts were supplied
in this worktree; the requested defects were reproduced from the task findings,
not reinterpreted as approval. Three fresh reviewers, an independent tester,
latest integrated-destination SHA qualification and non-force delivery remain
parent-owned gates; none are claimed by this implementer. Parallel session-results
repair and shared runtime/admission remain outside package ownership.
