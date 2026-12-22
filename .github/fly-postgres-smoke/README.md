# Bounded Fly Managed Postgres persistence proof

Dispatch `.github/workflows/fly-postgres-smoke.yml` at the source revision being
qualified. It has two sequential, independent `ubuntu-24.04` jobs, each checking
out `github.sha`, installing this package's frozen lock, downloading/verifying
Fly CLI, starting its own proxy and opening its own Postgres connection. No
artifact, output, local file or job output supplies the reader's expected data.

Configure **Actions secrets**, not Actions vars:

- `FLY_API_TOKEN`: authorized to proxy the existing Managed Postgres cluster.
- `FLY_MPG_CLUSTER_ID`: the existing cluster's explicit non-interactive ID.
- `WORKFLOW_DATABASE_URL`: a complete PostgreSQL URL with username, password and
  database. The original direct Fly URL (including one without an explicit port)
  or a previously prepared localhost URL is accepted.

The URL's endpoint alone becomes `127.0.0.1:16380`. Credentials, database and
applicable URL settings are retained. Host/port query overrides are rejected.
Without an explicit `ssl`/`sslmode`, TLS uses `verify-full`, with the original
hostname as TLS server name (not the rewritten IP). Explicit TLS settings are
not downgraded or replaced; e.g. an explicitly supplied `sslmode=disable` is
respected, not inserted by this tool. For a localhost URL with verifying TLS,
the certificate must be valid for that supplied hostname: prefer the original
Fly URL rather than weakening verification. Private CAs require an explicitly
configured trust chain. TLS/permissions/connectivity problems fail closed with
phase and allowlisted code only, never raw error messages or proxy output.

## Existing privileges and record lifecycle

No cluster, database, user, extension or broad migration is provisioned. The DB
principal needs CONNECT and permission to create schema
`fly_persistence_proof_v1` (or USAGE/CREATE on that existing proof-owned schema),
and CREATE/SELECT/INSERT/DELETE on its `records` table as applicable. Existing
objects must be compatible with this proof's schema; incompatible objects fail.
Reserve that namespace for the proof, and use a least-privileged dedicated user.

The writer uses `CREATE ... IF NOT EXISTS` and inserts **one** bounded record,
keyed by repository + run ID + run attempt, with source SHA and deterministic
payload. Duplicate writes fail; there is no upsert or old-row fallback. The
reader independently reconstructs the exact expected payload, locks that exact
row, verifies every field, then deletes with all three fields as predicates in
one transaction. Missing/mismatched rows or pre-commit failures roll back and
retain evidence. No truncate, drop, unrelated delete or historical cleanup runs.
A failed attempt can leave its one row for operator diagnosis. Re-running all
jobs uses a new attempt identity; re-running only the reader cannot accept a row
from a previous attempt. A reader-only rerun should therefore fail safely.
As with any database transaction, connection loss during COMMIT can leave an
ambiguous outcome: the server may have committed deletion before the client
learns of success. This is not resolvable by a client-only rollback guarantee.

Each job has an eight-minute outer limit. Connection/lock/statement/client
query limits are 4/3/5/7 seconds. Readiness makes at most 12 connection + actual
`SELECT 1` attempts, with one-second pauses; a listening socket is insufficient.
A three-minute cooperative deadline stops the proxy. Occupied ports and early
proxy exit fail; there is no alternate route, port, sudo, or connection fallback.
Temporary binary/archive/HOME/config state is created under owned `RUNNER_TEMP`
(or local OS temp), removed in finally after process cleanup, and never uploaded.
On ordinary failure, cooperative timeout and SIGINT/SIGTERM, cleanup closes the
DB client, terminates/reaps the proxy, then stops its background WireGuard agent
with `flyctl agent stop` using the **same** isolated HOME/config/token environment.
No global agent stop or discovered-PID signals are used. Linux `/proc` inspection
matches only the unique task executable, `agent run` arguments and job environment;
it checks for an agent after proxy reaping and waits up to five seconds for exit
after the bounded stop command. No-agent/early-start exits skip the stop command;
a nonzero stop result is never silently accepted. Agent output is discarded.

The pinned CLI's stop command sends a kill request but does not wait for process
exit, so observing exit is required before deleting the binary/HOME/config. An
orphan is not our direct child and cannot be reaped with Node's child wait; exited
zombies have released private state and are left for their OS parent to reap.
If proxy reaping, agent inspection or shutdown fails, cleanup reports a fixed
allowlisted code, sets a failing exit status, and **retains private state** rather
than unlinking files beneath a possibly live helper. This retained state can
contain credentials: the parent/operator must resolve it privately; it is not an
artifact. An original operation failure is reported separately and not replaced
by cleanup failure. Forced runner destruction cannot execute finally. The summary
contains only phase/result, not connection metadata.

## Pins and local commands

Node **22.23.5**, pnpm **12.18.0**, `pg` **8.16.3** and
`pg-connection-string` **2.9.1**. This directory has its own pnpm workspace and
lock: do not install at repository root or reuse sibling node_modules.
Fly **v0.5.39**, official Linux x86_64 archive:

`https://github.com/superfly/flyctl/releases/download/v0.5.39/flyctl_0.5.39_Linux_x86_64.tar.gz`

SHA256: `0c279dccc5404d74b7e23f917c63f7bd428fe66af7530bfb9bf47a84c5be5761`.
The bounded archive is hashed before extracting only `flyctl`; its version is
checked before proxy execution. There is no install script or global config.

Credential-free validation from this directory:

```sh
echo 'Goal: install only the frozen proof package and run deterministic offline-service tests.'
pnpm install --frozen-lockfile --ignore-scripts
pnpm test
```

Parent/operator-only live local proof, from this directory on Linux x86_64:
use a new non-sensitive numeric run ID and the same identity in two **separate**
process invocations. The schema path below is the deployment's existing varlock
schema, not a file to print or commit. Confirm its configuration with the parent.

```sh
export GITHUB_REPOSITORY=owner/repository
export GITHUB_RUN_ID=123456789 # choose a fresh local numeric ID
export GITHUB_RUN_ATTEMPT=1
export GITHUB_SHA="$(git rev-parse HEAD)"
echo 'Goal: write a local run-bound proof using secrets injected by existing varlock configuration.'
varlock run --path /var/lib/vd/vault/gh-agentic-workflows/.env.schema --inject vars --filter 'FLY_API_TOKEN,FLY_MPG_CLUSTER_ID,WORKFLOW_DATABASE_URL' -- node --experimental-strip-types main.ts write
echo 'Goal: independently connect again, verify persisted payload, and delete only this proof row.'
varlock run --path /var/lib/vd/vault/gh-agentic-workflows/.env.schema --inject vars --filter 'FLY_API_TOKEN,FLY_MPG_CLUSTER_ID,WORKFLOW_DATABASE_URL' -- node --experimental-strip-types main.ts read
```

Tests use synthetic configuration, transactional storage and process/client seams
for routing/TLS, run identity, exact SQL verification, rollback/isolation, retries,
redaction, checksum failure and real child-process exit/termination behavior.
Injected cleanup seams cover scoped stop arguments/environment, no-agent startup,
shutdown errors/timeouts, exit-before-removal ordering, retained state on failure,
and preserving the primary failure. Cleanup source grounding is Fly v0.5.39
[`stop.go`](https://github.com/superfly/flyctl/blob/v0.5.39/internal/command/agent/stop.go)
and [`Client.Kill`](https://github.com/superfly/flyctl/blob/v0.5.39/agent/client.go);
see also the [official stop documentation](https://docs.fly.io/flyctl/cmd/fly_agent_stop).
They do not qualify Fly, database privileges or certificates. Successful live
execution proves network + Postgres persistence across independent job clients,
**not** a full TanStack/agent lifecycle, parallel scheduling, durability under
server failure, or independent review.
