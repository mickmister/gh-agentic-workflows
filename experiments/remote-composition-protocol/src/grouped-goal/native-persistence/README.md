# Native PostgreSQL persistence

`postgresNativePersistence(options)` owns a pool, typed `LogStore` and typed
`SessionIndexStore`. Call `migrate()` explicitly with a setup role before use;
call and await `close()` on every independently constructed instance. Concurrent
setup calls acquire a transaction advisory lock before any schema/catalog mutation,
including first creation; setup does not require a permanent single writer. No Harness
host, scheduler, model provider, or product entry is changed here.

## Authority

Deployment selects a validated PostgreSQL schema and a pool authenticated as a
role restricted to that schema. Migrations do not provision production roles or
grant privileges. Runtime roles need schema USAGE, table SELECT/INSERT/UPDATE/DELETE
and sequence USAGE/SELECT, not schema CREATE. The native test exercises these
privileges and foreign-schema denial on real PostgreSQL.

`authorizeLogId` is a trusted constructor-bound admission registry predicate over
**entire opaque native keys**, not a tenant-prefix decoder. Root and native
children retain their shared native log key unchanged. `tenants` explicitly binds
the index tenant set (or a trusted registry predicate); omission of tenant means
`''`. Never wire either predicate, pool configuration or schema from browser,
model or ordinary caller claims. A namespace must contain only that deployment's
authorized tenant logs. The scan has no invented tenant filter; registry mismatch
fails closed, and direct methods check admission before querying/creating a row.
Index membership is display/access metadata, not executor authority.

## Durability and lifecycle

Every mutating method uses its own PG transaction; owner-row locks serialize log
append/consume, offers, acquisition, snapshots, cuts and delete. Reads that need
head/truncation consistency use a repeatable-read transaction. JSON is copied by
serialization; text storage preserves the native serialized equality used for
offer deduplication. BIGINT positions/epochs are exposed as native JS numbers,
so deployments must retire/migrate before JS safe-integer exhaustion.

Subscriptions use retained monotonic change versions with 25ms default polling.
They coalesce writes between polls and may give an initial wake for preexisting
history: wakes are hints, never consumption ACKs. Every subsequent poll discovers
missed changes without LISTEN/reconnect state. Unsubscribe stops callbacks;
close stops all intervals and callbacks, rejects newly starting work, and drains
all admitted operations (direct reads, scans, index reads/lists, polls and
transactions), including connection-queue waits, before ending the owned pool.
Close is idempotent. Empty append remains an unconditional no-op even after close.
Poll errors and listener exceptions are logged in isolation. No global event
emitter or standing service exists. Stop application ingress before close;
a blocked database query must be bounded by deployment PG statement/lock
timeouts. Adapter close itself does not cancel committed or in-flight work.

Lost COMMIT ACK is surfaced as failure. Reconcile exact records by `read`, pending
IDs by `listOfferedInputs`, and dedup identity via equal/changed `offerInput`.
A `LogConflictError` is never converted into success by the adapter.

Native delete is intentionally unfenced; it clears data/offers/snapshot/pin/wake
and retains the monotonic owner epoch tombstone. Native acquire can reopen a
deleted log. **The application must forbid delete/reacquire of live or pinned
lineage**, retain incarnation/dedup/reference manifests beyond retry horizons,
and independently verify snapshot/prefix/state before truncating. No app manifest
or cross-store/application transaction is invented here.

Installed persistence 1.2.0's memory implementation accepts repeated pending IDs
within one `consumes` batch; this adapter matches it, including consume-only
append. This supersedes the reviewed design's stricter repeated-ID rejection for
native compatibility. Native offer equality compares serialized JSON, including
object property order, not jsonb text formatting. Session revisions use fresh
UUIDs (stronger ABA protection than the contract's permitted content ETags).

## Qualification

From the experiment directory:

```
pnpm run typecheck
NATIVE_EVIDENCE=/absolute/owned/private/path pnpm run test:native:persistence
```

The runner defaults to 6,000,000,000 free bytes before native start and monitors
the floor during tests. An operator can explicitly set `NATIVE_MIN_FREE_BYTES`
to a positive integer byte count for a bounded run. For example, the temporary
3 GB qualification allowance uses `NATIVE_MIN_FREE_BYTES=3000000000`; each capture
records the selected threshold alongside available space. This is a test-runner
resource guard, not an OS or PostgreSQL setting.
PostgreSQL defaults to the machine's pinned 15.20 executable directory;
`NATIVE_PG_BIN` can explicitly select another installed directory. Evidence paths
must be new per run; captures and stopped PG data are retained, not deleted.
The suite uses the published testkit unchanged and independent same-backend
adapter instances; only unimplemented unrelated chat/media stores are skipped.
