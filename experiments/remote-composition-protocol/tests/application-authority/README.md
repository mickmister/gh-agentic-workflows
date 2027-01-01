# Native application-authority qualification

`test:native:authority` selects the application-authority Vitest suite and reuses
`tests/native-persistence/native.ts` for the isolated PostgreSQL lifecycle. It is
maintained test tooling, not a runtime or approval of unfinished host dispatch.
It needs the experiment's existing dependencies and local PostgreSQL binaries;
it does not use inference or credentials.

From the repository root (outside the experiment directory):

```sh
NATIVE_EVIDENCE=/absolute/new/owned-authority-evidence \
NATIVE_PG_BIN=/absolute/postgresql/bin \
pnpm --config.verify-deps-before-run=false \
  --dir experiments/remote-composition-protocol run test:native:authority
```

The experiment explicitly uses the repository's `pnpm@12.18.0` package-manager
pin, including standalone `--dir` invocation. The pnpm option above uses existing
dependencies without automatic install or lockfile rewriting; provision
dependencies separately with the pinned frozen lockfile when necessary.

Start pnpm from the repository root as shown so the machine entry point selects
the pinned version. Starting Corepack from an unrelated directory can select a
different version before `--dir` is processed; the explicit pin then refuses that
mismatch. Use the repository cwd instead of disabling the version check.

Use a **new, owned, absolute evidence destination** for each run; do not reuse an
old database. `NATIVE_PG_BIN` optionally selects the directory containing
`postgres`, `initdb` and `pg_ctl`; otherwise the shared runner's default applies.
`NATIVE_MIN_FREE_BYTES` optionally sets a positive safe-integer free-space floor
in bytes (default 6000000000). The runner checks space before setup and monitors
it during tests. Only lower that floor under explicit bounded-run authorization.

Leave `NATIVE_TEST_CONFIG` unset or set it to
`tests/application-authority/vitest.config.ts`. A conflicting inherited value
is refused before importing the runner, creating evidence, or starting services.
The runner resolves the experiment from its module URL, not the caller's cwd;
absolute evidence and binary paths keep invocation independent of cwd.

Inspect `vitest.json` for actual suite identity, all 48 authority cases and their
results, rather than relying on the package exit code alone. Retain
`native-commands.private.json`, `application-rows.private.json`,
`postgres.private.log`, `disk-latest.json`, `quiescence.json` and the owned
`pgdata/` alongside it. The runner stops its database in `finally`; confirm the
stop command succeeded, `quiescence.json` reports `stopped: true`, and the owned
cluster has no `postmaster.pid`. Retain failures for diagnosis as well.

These source files and instructions belong in Git. Raw command/application
records, logs and databases are private run evidence: keep them outside tracked
source, never commit them or upload them as Actions artifacts. Historical
captures are not runtime dependencies and must not be rewritten by this command.

`pnpm --dir experiments/remote-composition-protocol run typecheck` includes this
entry and the authority tests. Run `pnpm run lint:unstaged` at the repository root
for the worktree-local padding check.
