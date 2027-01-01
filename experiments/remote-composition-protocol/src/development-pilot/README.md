# Single-job development pilot v1 (hardened fixture)

Isolated experiment only; no current-runtime change. Parent owns planning, review,
approval and any invocation. No agents or Docker were invoked for this follow-up.
**Not a claim of live support:** parent reports the Astra review request failed
because the model was missing. CLI flags, model availability, authentication and
permission enforcement remain unverified here. No provider/model fallback exists.

## Offline validation / local fixture

From `experiments/remote-composition-protocol`, use existing binaries directly:

```sh
./node_modules/.bin/tsc --noEmit
./node_modules/.bin/tsx --test src/development-pilot/*.test.ts
./node_modules/.bin/tsx src/development-pilot/local.ts --fixture
```

These commands avoid package-manager auto-install. Equivalent scripts are
`pilot:development` (fixture by default) and `test:pilot:development`.
The parent can use `npm run pilot:development:docker` (npm run does not install)
or the direct binary command below. Docker proof is fixture-only:

```sh
./node_modules/.bin/tsx src/development-pilot/docker.ts --print # prints args, no Docker
./node_modules/.bin/tsx src/development-pilot/docker.ts         # PARENT ONLY: runs Docker
```

`docker.ts` supplies the requested pinned image
`ubuntu@sha256:9a04f13b3f80ef056361e30868593b1cfd2279fe19e4081cb93a90bf56819d6a`,
`--rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges
--user 1000:1000 --tmpfs /tmp:rw,mode=1777
--tmpfs /app/.pilot-private:rw,mode=1777 -e HOME=/tmp -w /app`.
Exactly four read-only binds: package `node_modules`, `src/development-pilot`,
`package.json` at corresponding `/app` paths, and resolved `process.execPath`
at `/usr/local/bin/node`. Container command:
`node --import tsx src/development-pilot/local.ts --fixture`.
No repository-root, credential, HOME or Docker-socket bind. No dependency install.
The parent reported success with this recipe; this implementation's Docker
execution has **not** been run by the implementer. Image must already be cached
for offline use (Docker may otherwise try pulling before container networking
applies). Existing package node_modules must be self-contained and readable by
UID 1000; mounted Node must be compatible with the image/architecture. No silent
mount additions or fallback. Container private evidence is tmpfs and disappears
with `--rm`; stdout contains only compact outcome and an ephemeral evidence path.

## Workflow / Harness

`pilot.ts` retains native Workflow `disposable-development-pilot@v1`, exact
installed dependency pins, named `implement-round-N`, `checks-round-N`,
`review-round-N` steps, two total rounds (one repair), and memory stores.
Harness `host.submit({input:{op:'agent',...}})` invokes `defineAgent.run` without
chat/router/model SDK or delegation. Installed `ai-harness/src/host.ts` queues
submitted inputs; explicit `host.recover(threadId)` pumps them locally and
`session.agentRun` attaches results. Separate Harness threads and original
OpenCode session IDs per role.

`plugin.ts` exports reusable `openCodePlugin`: `definePlugin` with explicit
`lifetime: 'session'`; `setup(ctx)` returns `{ agents: [defineAgent(...)] }`.
`defineHarness` mounts it with `plugins: () => [openCodePlugin(...)]`, not a
static harness agent. The trusted thread-to-role map binds each setup to its
role; caller role mismatch fails before the transport runs. `ctx.state` holds
`{ role, turns, sessionId }` per session; state reads are asynchronous in installed
0.10.0. Failed turns still persist an observed original CLI session ID. A shared
job-local identity registry prevents cross-role original-session reuse and lets
the workflow find available sessions for interviews. It is not durable storage.
The plugin only executes explicitly supplied inputs: the workflow still owns
main-outcome capture and subsequent separate interview dispatch.

`plugin.test.ts` uses the actual installed 0.10.0 host to inspect plugin/agent
registration, exercise plugin-contributed agents, inspect session plugin state,
and verify thread-role binding, independent turn counts, failure identity
preservation, replacement rejection and cross-role session rejection. Full
workflow tests separately exercise direct `op: 'agent'` dispatch through this
plugin. No adapters or model calls are needed for these fixtures.

In installed 0.10.0 `defineHarness.expose.agents` validates static registrations
before session plugins mount; naming this plugin-only agent there throws. The
pilot therefore uses trusted local `host.submit`/session APIs without exposing
it to external clients. This is not a remotely exposed/authenticated API.

Plugin `middleware`/`agentMiddleware` wrap TanStack chat activity; this direct
`defineAgent.run` calls an external CLI instead of `ctx.chat`. Consequently chat
middleware does not govern OpenCode prompts, tools, provider requests, tokens,
costs or its subprocess environment. Plugin ownership/state/registration are
real, but external CLI permissions, process bounds, session validation and
private evidence still belong to this adapter. No Harness model telemetry or
middleware enforcement is claimed for that external process.
Installed source inspection is documented in the original implementation:
`ai/src/activities/chat/agents/define-agent.ts`, Harness agents/define/protocol/
host/session, persistence memory source and Workflow runtime declarations.

Main result is captured **before** separate read-only environment-interview
turns in every available original session, including on failure/cancellation.
No interview instructions in main prompts. Interviews have fresh independent
bounds; unavailable sessions are not fabricated/replaced. Interview failures are
separate from main outcome, but local CLI exits nonzero if either phase fails.
Fixture reviewer and interview outputs are deterministic test data, not genuine
independent semantic assessments or environment findings.

## Safe checks and reviewed candidate

Only this tiny candidate language is accepted, before any check subprocess:

```js
export const answer = () => 42;
```

The integer can be 0–999 in canonical decimal, with one optional final newline.
No expressions, imports, comments, extra statements or other whitespace variants.
Bounded reads reject symlinks, non-files and oversized input; the test file must
exactly match the host-owned fixture template. `checkFixture` parses the number
and runs fixed trusted Node assertion code with that number as an argument.
**Agent-written JavaScript and the fixture test are never imported or executed
on the host.** No eval, dynamic import, shell or candidate-file Node execution.
Thus even a concurrent file replacement cannot make the checker execute it.

The check captures exact validated source. The reviewer receives that same
source (a pre-review reread must match); a post-review snapshot of candidate and
test must still match before qualification. Candidate mutation invalidates
approval. This is snapshot validation, not an immutable filesystem or OS sandbox;
untrusted CLI processes could still modify files outside these checks if their
permissions/outer sandbox are ineffective.

## CLI isolation / unverified proposed live path

The opt-in `local.ts --live` path constructs every main, repair and interview
command with `--model openai/gpt-6.1-sol` for implementer or
`--model openai/gpt-6.3-astra` for reviewer, and `--pure`, alongside
`run --format json [--session ORIGINAL] PROMPT`. No substitution if unavailable.
JSONL events must freshly report the expected original session on **each** turn;
a supplied `--session` argument alone is not evidence. IDs are observed while
streaming so a later failure still permits the mandatory interview attempt.
Role-specific JSON outcomes are validated and session changes fail closed.

CLI environment is built from fixed PATH `/usr/local/bin:/usr/bin:/bin`, LANG,
TZ, a fresh per-role package-local HOME (retained across that role's turns),
XDG config/data/cache paths under it, and generated permission configuration.
No `process.env` inheritance, provider keys, auth files, NODE_OPTIONS, proxy or
external configuration variables are forwarded. No credential access/provisioning
is implemented: live calls may simply fail for lack of model/auth/binary access.
Checks get only fixed PATH/LANG/TZ, no HOME or credentials. All subprocesses
default to an empty environment if none is explicitly supplied.

Proposed OpenCode permissions default-deny except read/glob/grep and implementer
main edit. Reviewer and interview edits, shell, tasks and network tools are not
allowed by this generated config. `--pure` behavior and config precedence are
not validated against a real CLI. Existing CLI/plugin startup behavior and path
confinement are not proven. A parent must use an outer capability-constrained,
secret-free disposable environment for any future authorized real invocation.
Do not run it against a real repository. CLI HOME isolation is not an OS sandbox.
Subprocess limits cover direct child timeout, cancellation, output and errors,
not arbitrary descendant-process containment. No cross-process recovery claim:
Workflow/Harness stores are deliberately in-memory.

## Private evidence

Owner-only `.pilot-private/run-*` contains disposable fixtures and sequence-named
mode-0600 JSON captures (CLI results, responses, main outcome, interviews, native
history), never overwritten; ignored by git. Test fixtures and early captures
remain private, not deleted. Live text could be sensitive despite prompts: never
publish raw captures. No secrets were inspected. No model, network test,
deployment, commit or destructive cleanup was performed.
