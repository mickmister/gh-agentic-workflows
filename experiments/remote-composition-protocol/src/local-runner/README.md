# Local native workflow runner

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
automatic lock stealing, authenticated multi-user service, OS sandbox, live
notification, auto-refresh, draft persistence, or arbitrary workflow discovery.
Same-user hostile filesystem mutation is outside this local trust boundary.
Status and inbox currently return at most 1,000 runs; no pagination UI is offered.
The TTY interaction is tested through injected prompts, not a real terminal/PTY.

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
