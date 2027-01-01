# alohak (pre-alpha)

A compiled ESM Node CLI for built-in local native workflows and an explicitly selected trusted TypeScript module. Requires Node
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
experiment, not a server or sandbox.

## Trusted single-module pilot (prealpha.1)

Export `createWorkflow({ id: 'report', version: 'v1' }).handler(...)` as the default
from one authored `.ts` module. Import `createWorkflow` from the native
`@tanstack/workflow-core` dependency in your app. Node executes it using native
strip-types; use erasable TypeScript and an ESM (`type: module`) project. No tsx,
transpiler or ambient workflow discovery is involved. The module has full process
permissions: select only reviewed trusted code. Do not import target repository code.
The first pilot supports one authored module plus native/package and Node imports;
local helper modules are **not** fingerprinted and are outside this pilot contract.
An ancestor `package-lock.json`, `pnpm-lock.yaml` or `npm-shrinkwrap.json` is required.

```sh
alohak run workflows/report.ts '{"review":true}'
alohak --workflow workflows/report.ts status
alohak --workflow workflows/report.ts watch --once
alohak --workflow workflows/report.ts inbox
alohak --workflow workflows/report.ts answer '<complete-ticket-json>' '{"summary":"Reviewed"}'
alohak --workflow workflows/report.ts recover
```

`alohak --workflow workflows/report.ts run '{}'` is equivalent to the run shorthand.
Each canonical module path **and source+lock pin** gets its own database/progress
directory under `ALOHAK_HOME`, separate from built-ins, other modules and older
revisions. Editing the module or lock starts a fresh namespace automatically; no
home switching is needed. An old inbox ticket cannot be answered under a new pin.
To access old status/watch/inbox/answer/recover, restore the original module bytes
at the same canonical path and the original lockfile bytes at the same path. Old
runs remain stored, not migrated or replayed under edited code. Archive those
source/lock revisions before iterating on workflows with pending reviews. A stored
fingerprint is checked before opening the runtime or importing workflow code.
Do not edit source/dependencies during a command. This is a replay guard, not dependency integrity verification or
a sandbox; install from the lock with scripts disabled. Status does not import the
workflow; watch reads snapshots only and may still show stale pinned evidence.
Native errored/aborted runs, nested recovery failures and failed answers exit nonzero.
External progress uses syntax-only source manifests with actual step locations. Native form metadata
uses the same standard form contract as built-in reviews; exact inbox tickets are
required.

## Build from the experiment directory

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run build:cli
pnpm run test:cli
npm pack ./dist/alohak --pack-destination ./dist
```

The standalone package is staged in ignored `dist/alohak`; no publish is part of
the build. Install the resulting tarball in a separate prefix to test packaging.
