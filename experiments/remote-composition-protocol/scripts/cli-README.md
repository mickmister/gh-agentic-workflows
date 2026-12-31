# alohak (pre-alpha)

A compiled ESM Node CLI for two built-in local native workflows. Requires Node
22.19 or newer. No TypeScript loader, live models, credentials or external
services are needed. The native workflow packages use pinned GitHub release
URLs, so dependency installation needs access to those releases as well as npm.

```sh
alohak --help
alohak --version
alohak run local-budget '{"items":[{"name":"Hosting","cents":1200}],"ceilingCents":2000}'
alohak run local-release '{"release":"local-v1"}'
alohak status
alohak inbox
alohak answer '<complete-ticket-json-from-inbox>' '<answers-json>'
alohak watch --once
```

Run `alohak` without arguments in a TTY for interactive workflow selection and
review forms. `local-budget` computes a budget; `local-release` pauses for a
checklist review and never deploys anything. Copy the **complete** inbox ticket
when answering; stale or duplicate tickets are rejected.

Storage defaults to `~/.alohak/local-runner`. Set `ALOHAK_HOME` to an absolute,
owned real directory with mode 0700 to isolate it. Inputs and answers persist in
plaintext. Only one command may own the PGlite database at a time. After a crash,
verify the recorded PID is no longer running before removing only `owner.lock`,
then use `alohak recover` (native lease expiry may require waiting).

`watch [runId] [--once]` reads private, best-effort progress snapshots without
opening the database. Original workflow TypeScript ships as **syntax data** for
source locations/hashes, not executable code. Snapshots can be stale; native
status and pending tickets remain authoritative. This is a local single-user
experiment, not a server, SDK, or arbitrary workflow loader.

## Build from the experiment directory

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run build:cli
pnpm run test:cli
npm pack ./dist/alohak --pack-destination ./dist
```

The standalone package is staged in ignored `dist/alohak`; no publish is part of
the build. Install the resulting tarball in a separate prefix to test packaging.
