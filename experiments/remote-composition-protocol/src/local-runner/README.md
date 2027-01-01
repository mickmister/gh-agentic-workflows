# Local native workflow runner

## Compiled npm CLI

From `experiments/remote-composition-protocol`, run `pnpm run build:cli` to stage
`alohak@0.1.0-prealpha.0` in ignored `dist/alohak`, then `pnpm run test:cli` and
`npm pack ./dist/alohak --pack-destination ./dist`. See the shipped
[short CLI README](../../scripts/cli-README.md) for usage and storage limits.
This focused build compiles only the local runner dependency graph; it does not
move the experiment or include agent/model integrations.

## Slow development no-op capture

[Round two screenshot](repair.png) · [Repair loop and interview recording](loop.gif)

These local tmux captures use controlled PGlite data and 2.5-second steps.
The recording shows selected frames. The summary stays visible during scroll.

`develop-noop.ts` leaves `../development-pilot/develop.example.ts` intact. Importing
it does not run anything. It uses native `createWorkflow`, ensures the supplied
store schema, preserves its own syntax manifest at launch, wraps the store with
`progressStore`, and disables runtime telemetry. Only delays are simulated: no
credentials, network, agents, Docker, checkout, or repository operations.

Parent invocation from the package directory, via an external private TS driver
executed with `pnpm exec tsx /absolute/path/to/driver.ts`:

```ts
import { runDevelopNoop } from '/absolute/path/to/experiments/remote-composition-protocol/src/local-runner/develop-noop.ts';
// Parent supplies a fresh native createDrizzlePostgresWorkflowStore({ db })
// backed by its authorized Postgres connection (or PGlite for testing).
await runDevelopNoop(store, '/absolute/owned/real/private-home', 'unique-run-id', 5000);
// Parent closes its DB connection after completion.
```

The home must already exist with mode 0700, owned by the caller, without symlink
components. Use a fresh run ID and one writer process per run. No CLI DB wiring
is added. In another terminal (same home), run:

```sh
ALOHAK_HOME=/absolute/owned/real/private-home pnpm exec tsx src/local-runner/index.ts watch unique-run-id
# Or append --once for a plain-text snapshot.
```

The fixture has **14 steps**: discover, checkout; implement/checks/test in round
1 (tests need repair); implement/checks/test/review/verify in round 2 (approved,
break); record-outcome; interviews for the participant set (implementer, tester,
reviewer). Default delay is 5s per step (~70s plus store overhead); pass 1 for fast
tests. Failed-check and failed-test `continue`, approved verify/break, and dynamic
IDs mirror the pilot. The explicit ordered fixture plan is separate from syntax;
projection never evaluates the workflow to guess loop counts.

The pinned summary shows completed/total, remaining **including active**, current
ID and next three IDs on narrow/wide screens and `--once`, even when details are
scrolled. Unknown loops show done/active and remaining unknown. Duplicate,
out-of-order, missing finished evidence or contradictory plan/state removes exact
totals; failure/abort remains its actual outcome, not completion. Completed IDs
must match the ordered plan prefix exactly, including order. Conflicting state
membership also suppresses the numeric completed count; failed evidence disables
plan totals. Waiting is shown as blocked, not active. Closed runs show unfinished
planned steps (when known), never remaining work, Next, or future step IDs. A valid
plan suppresses redundant syntax-only possible sites.

Actual callbacks provide ID/timing-only live observation and a ~4s heartbeat
(normal native STEP_STARTED events are not durable). Durable completion/failure
wins over live observations, and callback start timing survives durable recapture.
Snapshots remain private, payload-free, best effort; they are not authoritative
execution state. Serialization prevents races within the writer process only;
multiple writers for the same run/home are unsupported. Interrupted observations
can become stale. No Fly/Postgres capture is performed by these tests.

Targeted checks:

```sh
pnpm exec tsx --test src/local-runner/develop-noop.test.ts src/local-runner/progress.test.ts src/local-runner/watch.test.ts src/local-runner/runner.test.ts
pnpm exec tsc --noEmit
```

An isolated local adapter, not a replacement for the repository runtime. No
issue tracker, server, agent, model, deployment, Docker or external service is
used. Requires the package's installed dependencies, including `@clack/prompts`
1.9.1. Run `npm run local` in the package directory. Use the arrow keys and
Space to toggle choices. Press Enter to confirm the selection, then Enter twice
to finish each comment. An empty comment is fine. Review the response and
choose Submit. Cancel leaves the request pending but discards unsaved edits.

From `experiments/remote-composition-protocol`:

```sh
# Terminal: choose workflow / status / pending inbox / explicit recovery
./node_modules/.bin/tsx src/local-runner/index.ts

# Noninteractive JSON commands, each usable from a new process
./node_modules/.bin/tsx src/local-runner/index.ts run local-budget \
  '{"items":[{"name":"Hosting","cents":1200}],"ceilingCents":2000}'
./node_modules/.bin/tsx src/local-runner/index.ts run local-release \
  '{"release":"local-v1"}'
./node_modules/.bin/tsx src/local-runner/index.ts status
./node_modules/.bin/tsx src/local-runner/index.ts status '<run-id>'
./node_modules/.bin/tsx src/local-runner/index.ts inbox
# Copy ONE COMPLETE ticket object from inbox into the first argument:
./node_modules/.bin/tsx src/local-runner/index.ts answer '<ticket-json>' \
  '{"checks":[],"checks_docs_more_info":"Not yet reviewed","checks_more_info":"Need more time","summary":"Local release"}'
./node_modules/.bin/tsx src/local-runner/index.ts recover
```

`local-budget@v1` validates integer-cent line items, sums them in a native step,
and reports remaining budget and `withinBudget` (including false).
`local-release@v1` prepares a checklist in a native step, persists a real
`ctx.waitForEvent('release-reviewed', { id: 'release-review-v1', meta: { form } })`,
then computes readiness from the submitted checks. It never deploys anything.
Both are selectable in the terminal. Workflow inputs are editable JSON, not
hard-coded example executions.

## Persistence and exact continuation

The adapter creates `PGlite` on disk, uses Drizzle's PGlite driver with installed
`createDrizzlePostgresWorkflowStore`, calls `ensureSchema`, and registers the two
pinned workflows with native `defineWorkflowRuntime`. Native store runs, event
history and signal metadata are authoritative. There is no custom workflow
state machine or second review-queue table.

`inbox()` projects paused native signal waits carrying a standard form. Tickets
contain the run ID, workflow ID/version, durable step ID, signal name, last event
index and form. `answer()` reloads the native execution under exclusive local
ownership, checks the ticket's exact identity/revision, normalizes against the
stored form, and calls native `runtime.deliverSignal` with the exact run, step,
name and a deterministic delivery ID. It does not restart the workflow or infer
which wait to answer from a name alone. Duplicate/stale submissions fail. A
runtime error after accepted delivery is reported as the native result rather
than disguised as success. `recover()` explicitly invokes native `sweep()` for
interrupted admitted deliveries/runs, subject to native lease expiry; no daemon
or background timer runs.

## Form contract and terminal

Inspected `vibe-kanban-vscode-web/src/lib/beadsFormCore.ts` and its normalization
tests. This adapter supports the **standard JSON subset** `choices` and
`textarea`, including choice descriptions and optional required textarea.
It does not render HTML or implement the entire browser form/authorization API.

- Choices use Clack `multiselect` with `required: false` and initially `[]`:
  nothing prechecked; selecting nothing is valid.
- Every option gets its own multiline comment prompt, checked **or unchecked**.
- Every question gets independent question notes; textarea uses Clack multiline.
- JSON preview precedes an explicit submit/edit/cancel selection. The default
  action is **edit**, not submit. Editing retains the draft, including selections.
- Escape/Ctrl-C or cancel before delivery returns without changing the wait.
  Drafts are in memory only; cancellation discards the draft, not the pending form.
- Normalized choices are `{ "choice_id": true|false }`, not just selected arrays.
  Per-choice notes are `<question>_<choice>_more_info`; question notes are
  `<question>_more_info`. Nonempty text is preserved verbatim; empty text is
  omitted, matching browser normalization. False choice values are never dropped.
- Unknown fields/choices and invalid value types fail closed. Unlike permissive
  browser coercion, choice strings and string booleans are not accepted by the
  programmatic API; use arrays or explicit boolean maps. Required text is checked.

Reusable exports from `index.ts`: `createLocalRunner` (`run`, `status`, `inbox`,
`answer`, `recover`), form schemas/normalization, `collectReview`, `answerReview`,
`terminal`, and workflow catalog. `FormPrompts` permits offline terminal testing.
The entrypoint executes only when invoked directly, not when imported.

## Private storage and operational limits

Default storage: `~/.alohak/local-runner`. Override with an **absolute**
`ALOHAK_HOME`, e.g. `ALOHAK_HOME=/absolute/private/location` on every invocation.
The runner creates its home mode 0700; existing permissive/wrong-owner/symlinked
homes are rejected rather than silently changing them. Files contain private
inputs and responses in plaintext; this is filesystem privacy, not encryption.
PGlite may change internal data-directory modes, so privacy is enforced at the
0700 containing home rather than assuming its internal modes remain stable.

PGlite must have one process owner. Each primitive takes an exclusive 0600
`owner.lock`, opens the store, performs its native operation, closes it and
releases the lock. Human input holds **no** database or lock. Concurrent commands
fail with a busy message; they do not wait or share one PGlite database instance.
Abrupt termination may leave `owner.lock`. Inspect its PID/time and independently
verify no owner remains before manually removing **only that lock file**, then
invoke `recover` (and wait for native lease expiry if needed). There is no
automatic lock stealing, authenticated multi-user service, OS sandbox, live store
subscription, draft persistence, or arbitrary workflow discovery.
Same-user hostile filesystem mutation is outside this local trust boundary.
Status and inbox currently return at most 1,000 runs; no pagination UI is offered.
The Clack interaction is tested through injected prompts. Watch layout/navigation
are tested as pure functions; real terminal/PTY capture remains a manual check.

## Auto-refresh progress monitor

These local terminal captures use controlled data. The recordings show selected
frames from a real tmux session with shorter pauses between actions.

- [Browse two runs and watch a review finish](browse.gif)
- [Switch views and scroll on a narrow terminal](compact.gif)
- [Review pending](waiting.png) and [after a separate process submits the answer](finished.png)

From the package directory, in another terminal using the same `ALOHAK_HOME`:

```sh
npm run local -- watch
npm run local -- watch '<run-id>'
npm run local -- watch '<run-id>' --once
```

The monitor reads only private `progress/<sha256-run-id>.json` snapshots. It never
opens PGlite, takes `owner.lock`, starts work, delivers an answer, or recovers a
run. It works while a launcher owns the database. Refresh is once per second;
The interactive TTY uses an alternate screen with an open-first run list and
hierarchical, scrollable details. Selection stays on the same run ID across
refresh/reordering. At narrow widths it switches between list and detail views;
a single run ID starts in details. Arrow keys or j/k move through runs or scroll
details; Enter/right opens details, left/Backspace/Escape returns to the list.
q or Ctrl-C exits. Resize redraws cached data without starting another read.
The TTY has a compact step tree with branch glyphs, source-location children,
observed-state counts, selected-row highlighting and explicit pane focus. Short
run IDs appear first in the list. Details wrap to the usable pane width and
scroll bounds count wrapped rows; clipping/wrapping preserves graphemes and
accounts for two-cell flags and keycaps. The exit key leads the narrow footer.
Only changed rows are overwritten and their tails cleared; refresh does not
clear the whole screen. Restrained status colors and selection highlighting are
disabled when `NO_COLOR` is present.
Non-TTY output is appended, without terminal control sequences. `--once` prints
one complete plain-text frame even in a TTY. Refresh reads are awaited serially;
there is no overlapping read timer. Errors and SIGINT/SIGTERM/SIGHUP/SIGQUIT
restore raw mode, cursor and the previous screen and remove owned listeners.
Uncatchable SIGKILL cannot be cleaned up. Terminal control characters and bidi
controls in snapshot text are replaced, including run IDs.
Run IDs are hashed for filenames, never interpolated into paths.

Launch captures a syntax-only manifest from the original `workflows.ts` using
the installed TypeScript compiler API, not the workflow catalog or module
execution. It records `createWorkflow` IDs/versions, handler source locations,
source hashes, and `ctx.step`, `waitForEvent`, `approve`, `sleep`, `sleepUntil`
sites. Simple named local imports/helpers taking the context as a parameter are
followed within this directory. Callback bodies and unrelated `.step` calls are
ignored. Loops, conditionals, try/catch, dynamic/implicit operation IDs, unknown
helpers and unsupported context methods are marked as uncertain. This is not a
control-flow/type analysis: aliases/destructuring, namespace/default imports,
re-exports, callbacks, middleware and external helpers are not expanded. Never
interpret the source list as an exact remaining count or execution guarantee.

The launcher captures best-effort snapshots after successful native store event
appends, state saves, claims, waits, delivery and terminal transitions, plus an
explicit final capture after run/answer/recovery. These hooks reflect the
installed native store's durable methods, not simulated operation completion.
Done/current/waiting/failed are projected from native events and waits.
Optional evidence adds only native operation start/end timestamps, native
attempt-array lengths, and a human-gate flag/question count from validated
standard-form metadata (or a native approval request). No input, answer, result,
error text, raw form or event payload is serialized into snapshots. The release
gate links users back to the separate Clack pending review inbox only when
validated form metadata supports it; native approvals without form evidence
point to their owning approval interface instead. Watch cannot answer either. Agent activity is explicitly unknown: current fixtures provide none.
Static source IDs/locations and native operation IDs are included; do not put
secrets in IDs. Snapshot directory/files require 0700/0600 ownership checks;
writes use private temporary files and atomic rename. Persistence failures do
not fail a workflow. This adds local I/O per native write, not a production
telemetry service.

A run's manifest is saved at launch and preserved through answer/recovery, never
recomputed from changed source. Older runs or missing/corrupt manifests remain
explicitly unknown. Missing/unsafe/corrupt snapshot files are skipped. The
monitor shows timestamps: a crashed launcher can leave stale progress, and a
snapshot is never authoritative state. Closed runs show observed outcomes only.
Recovery's final scan is limited to the native list's first 1,000 runs (writes
for runs actually processed are also captured by the hooks).

`projection.ts` exports pure `projectProgress(snapshot, now)` and
`projectRuns(snapshots, now)` JSON-serializable models, also exported by
`index.ts`, for reuse by Canvas/CLI/MCP consumers without terminal rendering.
`progress-view.ts` owns display and navigation; `watch.ts` owns terminal I/O.
The projection distinguishes observed operations from possible source sites and
unknowns. It never computes an operation total. Duplicate IDs, loops, branches,
try/catch and dynamic IDs are not matched to native IDs. Unambiguous helper
locations retain their scope. Terminal runs omit current/waiting/possible work.

Updated time and snapshot age are separate from observed operation elapsed time.
Active runs without a wait and with age over 10 seconds (or invalid/future
timestamps) are marked `STALE ACTIVE`: recent evidence is absent and liveness
is unknown, not failed. A legitimate long operation may not write new evidence.
Paused/waiting runs and terminal outcomes show age without a stale-active warning;
silence during a long human wait is normal. Elapsed time ends at a native end event, or at the
snapshot timestamp for an unfinished operation; it does not continue ticking
past evidence. Native attempts are shown only where the event carries an
attempt array. Older schema-1 snapshots without optional evidence remain valid.

## Validation

```sh
./node_modules/.bin/tsc --noEmit
./node_modules/.bin/tsx --test src/local-runner/*.test.ts
# From repository root:
node --experimental-strip-types scripts/lint-padding.mts
```

Tests exercise real persistent PGlite/native runtime, reopen across independent
Node processes, exact continuation, multi-run inbox isolation, unchecked choice
comments, false preservation, normalization, edit/explicit-submit/cancel paths,
stale/duplicate rejection and private-directory/ownership-lock rejection. Test
homes are private OS temporary directories, not the user's default database.
