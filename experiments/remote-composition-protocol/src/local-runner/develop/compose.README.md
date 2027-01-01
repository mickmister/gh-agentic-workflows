# Parent-only offline native composition

`compose.ts` joins the reviewed implementation and reviewer lanes in **one**
existing TanStack develop definition, one round, with an in-memory native journal.
No PostgreSQL, new engine, CLI enablement, credential adapter or product task.
Workers must not run this entry. Independent review of the complete changed path
is required before parent execution. Native success is not claimed by team tests.

## Original-session resume test

Use `--claude-resume` instead of `--claude-edit` after the budget to test continuity.
The split-session `--claude-edit` and trusted-authored baseline remain unchanged.
The parent previously verified the split native edit/submission/revise path in
79.536 seconds; that is not evidence of resume qualification.

The resume lane creates one parent-owned temporary private HOME/config/data tree,
keeps it across both guarded Varlock children, and removes it in finally after
composition (including failures). Per-turn proxy roots/certificates are still fresh
and removed by existing helpers. The Edit turn creates the implementation UUID;
the submission turn calls existing `createPreviewAgents` with `start: 'existing'`,
which supplies public SDK `resume` for that exact UUID, never `sessionId`, fork,
continue or replacement. Same workspace and private session tree are retained;
per-turn tools change from Read/Edit to submission-only MCP. Missing edit proof
or retained history prevents submission launch, with no fallback or retry.

The Edit receiver captures only its already validated complete Read/Edit history
and the successful reply it emits. This expected history remains private in parent
memory, not injected into SDK prompts or session storage. The submission receiver
requires that exact prior sequence and `PREVIEW_EDIT_OFFLINE_OK` in BOTH resumed
requests, followed by the existing exact bound submission prompt/tool/acknowledgement.
The edit child must independently settle successfully before continuation is
admitted. UUID equality alone cannot qualify. No native history is reconstructed
on disk or supplied as SDK conversation input.

Resumed framing is exact, with no optional reminder fallback: the first six
messages remain unchanged, including the original reminder, Read/Edit evidence
and successful reply. Message 7 is `role: 'user'` with exactly ONE text block:
`implementPrompt(cwd, contract)` with ephemeral cache metadata. The acknowledgement
request keeps those six identical, then the same single-block prompt without
cache metadata, followed by the exact submission call and acknowledgement (nine
messages total). A repeated reminder, missing/altered history or retained prompt
cache marker in request 2 rejects. Fresh non-resumed submissions still require
the strict two-block current UTC reminder plus cached prompt; single-block fresh
requests reject.

Parent-reported evidence: after approval `24b1b473`, the reviewed source rejected
the first resumed request because it expected a repeated UTC reminder. Parent
diagnostics verified all six retained messages exactly, and a fresh diagnostic-only
trial using this framing correction passed end to end in 82.050 seconds.

After independent approval `20a0108c`, the parent ran the reviewed source without
diagnostic changes in a fresh container. The run took 79.5 seconds. Both requests
retained all six edit messages. Claude submitted the verified Git change from
the original session. OpenCode requested a revision for the checked candidate.
TanStack blocked integration. Both interviews reported failure as expected.
Private session cleanup completed before the success marker. The parent confirmed
container removal. The test used fixed local model responses.

The resumed SDK boundary requires assistant and user evidence carrying the exact
original session UUID and explicit `parent_tool_use_id: null`. Missing provenance,
nested invocation evidence, or any explicitly conflicting session identity elsewhere
in the stream rejects before delivering Changes, including a contradiction after
the successful terminal. This guard applies only to the explicit resumed lane;
the existing public `createPreviewAgents` and split-session baseline are preserved.

Fixed diagnostics `resume-first-request-exact`, `resume-acknowledgement-exact`, and
`original-session-retained-history` emit bounded 0/1 flags before failed submission
qualification throws. The retained-history flag is 1 only after both exact requests
and full submission qualification; missing evidence produces zeros. No payload,
exception text, session UUID or private path is included. Distinct stdout success:
`compose-develop:claude-resumed-revise-blocked-cleanup-ok`. Parent must use the
same isolation prerequisites below, replacing the final flag in the edit command
with `--claude-resume`. Independent whole-path review precedes any parent run.
Controlled MCP tests verify actual SDK resume options and bound settlement,
and independently reproduce wrong assistant session, wrong user session and nested
actor contradictions using the public in-memory transport, asserting zero delivered
Changes outside the injected generator. Additional cases cover missing provenance,
other-event contradictions, post-terminal contradictions and missing execution evidence.
Receiver positives/negatives cover retained history and prior reply loss/mutation.
A connected synthetic Edit-to-submission test takes the validated callback history,
compares it with independently assembled wire history and the emitted terminal reply,
then completes both submission HTTP requests. It rejects retained cache markers,
lost replies, altered initial reminders, duplicate reminders and missing history.
The resumed receiver tests also mutate request 2 history, reminder count and cache
metadata. Empty continuation evidence rejects before launch.

Success publication now occurs only after private session removal and then a check
against the original deadline. Controlled filesystem lifecycle tests cover success,
composition failure, removal failure and deadline expiry during cleanup: no failed
case emits success, and composition failure still removes private state. A removal
failure rejects rather than certifying cleanup; it may leave private state requiring
parent disposal. These lifecycle tests do not attest native process supervision.
These tests do not prove native session persistence, serialization or isolation.

## Native Claude edit lane (parent only)

Append `--claude-edit` after the budget in the command below. Omit it to retain
the proven trusted-authored submission-only baseline. Admission accepts exactly
`--parent-network-none-disposable <positive-integer-budget>` with optionally that
single exact edit flag (or `--claude-resume` for the explicit continuity lane). Unknown, misspelled, duplicate or extra options reject
before container checks, imports or disposable Git creation; there is no fallback.
In edit mode the fixture
does not write the changed file: a guarded SDK child asks pinned Claude to Read
and then Edit exactly the absolute disposable `value.cjs`, changing only
`module.exports = 0;` to `module.exports = 1;`. The public permission callback
permits exactly one Edit callback, with exact path/old/new strings and explicit
`replace_all: false`; shell, other paths, duplicates and other callbacks are denied. The public callback metadata must carry exactly
`toolUseID: 'toolu_compose_edit'` with no `agentID` (original actor, not subagent).
Both callback-before-Edit-use and callback-after-Edit-use ordering remain supported;
permission must precede the successful Edit result.
**Read inside cwd is automatic in pinned Claude and does not invoke canUseTool.**
The callback is not a read-access boundary. Instead the original-session SDK stream
must show the exact Read tool_use and a successful matching tool_result before
Edit permission is allowed; the receiver independently requires exact Read history
before emitting Edit. Unexpected tool uses, duplicate/out-of-order results, failed
results and wrong-session evidence fail closed. Every SDK event must explicitly
carry the original top-level session. Assistant/user evidence must explicitly have
`parent_tool_use_id: null`; nested or missing provenance rejects. The terminal
must contain exactly an empty `permission_denials` array. SDK Read content must
exactly match `1\tmodule.exports = 0;\n2\t`; arbitrary nonempty contents do not
qualify. The parent observed this exact result in the native SDK and HTTP history.
Only Read/Edit are advertised; no native shell or MCP
submission is exposed in this edit session. Varlock still owns strict loopback
synthetic authentication and separate TLS trust.

The receiver requires three ordered requests: Read, exact numbered Read result
then Edit, exact Edit success string then terminal reply. The pinned Read text
is exactly `1\tmodule.exports = 0;\n2\t` (including numbered empty second line).
Request 2 has ephemeral cache control on the Read result; request 3 removes it
from the retained Read result and places it only on the new Edit result.
Each response uses a distinct message ID (`msg_edit_1` through `msg_edit_3`) to
prevent native merging of separate tool calls. The exact Edit input includes
`replace_all: false` in response, retained history and permission validation. Wrong shapes fail
closed; no fuzzy parsing or fallback. Expected complete result messages are constructed
independently, including outer envelope keys; retained history must remain exact.
Exactly one matching proxy summary is required; duplicate or contradictory summaries
reject. SDK settlement requires exactly one original-session initialization before
Read evidence and one successful original-session result after the single Edit
permission plus ordered Read/Edit uses and successful matching results.
Duplicate initialization, failure followed by success, duplicate terminals and any
post-terminal message reject permanently. Any denied permission also disqualifies.
Fixed diagnostics report `edit-qualified`, `edit-receiver-completed`,
`edit-receiver-invalidated`, `edit-proxy-summary-exact`, `edit-request-1-exact`
through `edit-request-3-exact`, and `edit-three-requests`,
`edit-read-result-exact`, `edit-write-result-exact` as count 1/0, followed only on
success by `exact-file-diff` and `native-authored-change`. No file text or paths
are emitted. Parent must inspect these flags on mismatch before proposing a fix.
The guarded child also emits only fixed `edit-sdk-rejected` cause numbers into
private captured stderr: 1 permission, 2 parent provenance, 3 Read content,
4 terminal denials, 5 session, 6 tool use, 7 result order, 8 failed tool result,
9 settlement, 10 post-terminal, 11 initialization, 12 evidence error,
13 evidence content, 14 incomplete turn, 0 unclassified. No exception text or
native payload is printed. Parent summary diagnostics remain receiver-oriented.

After native edit completion the host independently requires a regular file,
exact resulting bytes, exactly one modified tracked path and exact one-line
Git diff (with object-ID metadata ignored). Only then does host Git commit the
edit and pass its actual SHA to the existing typed implementation submission.
The reviewer/check/no-integration requirements below remain unchanged. Host Git
is trusted setup, never a native Bash tool. Native edit capability is not OS
containment; network-none container isolation remains the parent's prerequisite.

**Session limitation:** Read/Edit use one fresh SDK session and a single ordered
three-request exchange. Typed Changes submission uses a second fresh SDK session
and separate Varlock exchange after host commit. There is no claimed continuity
between those sessions, no resume/retry, and no manufactured submission based on
edit success. This split is explicit because the commit SHA does not exist until
after independently verified edit and host commit. Authorship is native Claude
file editing under fixed synthetic responses, not autonomous model reasoning.
Controlled tests exercise permission denials, receiver shapes, absent/wrong/extra
file changes, plus the baseline real typed submissions; parent must execute the
actual combined edit lane after independent review.

## Authorship and exact data flow

Trusted fixture setup creates a disposable source baseline. The real provisioner
makes a separate task cwd and private staging ref at that base. Inside the native
implementation step, the baseline has **trusted fixture code author and commit**
a one-line change; the edit lane instead has **Claude edit, then host verify and
commit**. Commit messages and workflow task descriptions identify the selected
lane. Git author/committer identity remains the trusted fixture responsible for
the commit, not a claim of autonomous model authorship. After either commit,
the submission-only public SDK session submits the actual run/repo/base/commit
Changes via existing `submit_implementation` MCP.
The guarded Varlock child writes only the actual settled returned Changes into a
private fixture result file. Success booleans cannot manufacture Changes. The
parent returns those Changes to the workflow, which validates them, creates the
real squash candidate and executes a real Node assertion check.

The existing OpenCode/Harness turn helper receives that exact candidate/check and
round 1, allocates original native reviewer/interview sessions, uses its strict
loopback two-request fixture and returns the actual settled Review only after
receipt, history, original identity and cleanup verification. The fixed fixture
can only emit `revise` for this candidate. No approval or integration is permitted.
Workflow output must be blocked by exhausted rounds, staging and source HEAD must
remain at base, and both interviews must fail explicitly as unqualified. Interview
failures are separate from recorded main; no interview/native payload is printed.
All disposable Git roots are removed in finally. Native helper cleanup remains
mandatory; the parent owns whole-container descendant reaping on any failure.

Existing standalone helpers retain synthetic defaults. Parameterized contracts
are trusted fixture inputs, never arbitrary model output or dynamic commands.
The implementation contract/result files contain only fixture task/Git identities,
not credentials or native session history. Receiver request/ack checks, original
SDK session, strict terminal reply and Varlock summary remain required. The
reviewer retains its original strict framing and persisted receipt checks.

## Parent run after independent approval

Use one prebuilt, network-none, read-only, nonprivileged disposable container with
loopback, writable private `/tmp` and `/canary`, fresh empty HOME, no host configs,
credentials, sockets or writable checkout. Include installed dependency closure,
Git `/usr/bin/git` with `git-upload-pack` on PATH for `clone --no-local`,
Node, tsx, OpenSSL, Varlock **1.26.0** at
`/opt/varlock/bin/cli.js`, Claude **2.1.237** at `/opt/claude/claude`, OpenCode
**1.19.6** at `/usr/local/bin/opencode` and the pinned native provider closure.
Follow all isolation prerequisites in `../../agent-transport/preview-turn.README.md`
and `../../agent-transport/preview-implement-README.md`. Markers are refusal guards,
not evidence of isolation. Run baselines separately first. No runtime installs.

Inside that already-created container, from the experiment directory:

```sh
env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/tmp/empty-parent-home \
  PREVIEW_VARLOCK_NATIVE=parent-network-none \
  node --import tsx src/local-runner/develop/compose.ts \
  --parent-network-none-disposable 120000 \
  > /private-evidence/compose.stdout 2> /private-evidence/compose.stderr
```

Parent creates empty HOME/evidence directories first and supervises/reaps the
whole container under its original deadline. Deadline is bootstrap supervision,
not a product limit. Never retry a failed/uncertain run or relax checks.
Baseline stdout success is exactly `compose-develop:revise-blocked-cleanup-ok`;
edit-lane success is exactly `compose-develop:claude-edit-revise-blocked-cleanup-ok`.
A baseline token is never edit qualification. Failure
exits 1 with `compose-develop:failed`. Stderr contains fixed `{stage,count}` only:
`trusted-change`, `native-changes`, `checked-candidate`, existing reviewer fixture/
native lifecycle stages, `main-blocked`, `interviews-unqualified`. No paths,
SHA/session identifiers, prompts, tokens or native output are emitted. Raw evidence
stays private. A failed stage is not authority to infer later stages succeeded.

## Parent result

After independent review `6d9fb786`, the parent ran both baselines successfully.
The first combined container stopped before `trusted-change`. A separate Git
test reproduced the clone failure and passed with `git-upload-pack` available.

A fresh combined run took 62.904 seconds including container startup and exit.
Claude submitted the fixture change. The Node assertion passed. OpenCode
requested a revision on the checked candidate. TanStack blocked integration.
The source and staging references stayed at the base. The reviewer session
retained three messages after restart. Both interview attempts reported failure
as expected. The parent confirmed container removal.

## Controlled qualification

`compose.test.ts` executes actual Git provisioning/candidate/check and native
workflow with a real public SDK MCP submission and public Harness bridge tool
submission through the strict HTTP/SSE reviewer fixture. It verifies revised main,
no integration and separate interview failures. Stale Changes prevents review;
approval cannot qualify the fixture. Existing implementation/receiver/reviewer
negative suites remain required. No test here launches native agents or Docker.
`claude-edit.test.ts` additionally covers a positive controlled file edit through
host verification, actual commit/Changes, checked candidate, fixed revise, zero
integration and removed Git cwd. It independently inspects commit contents,
changed paths and lane-specific commit/task descriptions. Isolated SDK regressions
cover missing/failed/duplicate/wrong-session Read evidence, an unexpected Read
callback, exact Edit-only permission (including replace_all), missing/failed Edit
results, every settlement contradiction and permission violation without masking
those cases behind an unrelated Bash denial. Permission decisions are captured in
the generator and asserted outside the rejected turn; each negative also requires
its specific rejection cause. `preview-edit.test.ts` independently reproduces the
wrong callback ID, subagent actor, nested Read evidence, terminal denial and changed
Read contents counterexamples, plus valid controls in both callback orderings.
No assertion thrown inside a controlled generator can stand in for a denied
permission in these tests. HTTP regressions reject extra outer
result properties and changed retained histories; proxy regressions reject duplicate
and contradictory summaries. Entrypoint negatives prove invalid arguments reject
before native guards. These controlled edits are test-authored, not native authorship
evidence. Parent isolated diagnostics established the Read text/cache migration, unique
message IDs and Edit-only callback behavior in Claude 2.1.237. Following approval
`8f0b2ad6`, the parent isolated trial passed Read and proxy validation but rejected
the third request. Parent diagnostics established the exact Edit prefix
`The file <canonical-cwd>/value.cjs has been updated successfully.` followed by a
66-character single-line suffix starting with a space. Its UTF-8 SHA-256 is pinned
in `preview-varlock-edit.ts` as
`07ae8cd1b3507969e29b5bbac0c70915c629507a5e3ece363d4fba65aa31afe0`.
The receiver requires that exact path-bearing prefix, suffix character count,
leading space, no line separators and matching digest, then independently builds
the complete exact result envelope. No arbitrary trailing text is accepted.
The suffix text is neither reconstructed nor retained in source or diagnostics.
The native `editHandler` has no digest override, environment option or runtime
predicate input. A separate `syntheticEditHandlerForTest` seam pins a synthetic
suffix for controlled HTTP positives; native composition never calls that seam.
Negatives mutate suffix bytes/length/spacing/line breaks, prefix path, IDs, blocks
and outer fields. Structural negatives use matching synthetic digests to exercise
shape checks independently; a synthetic suffix cannot qualify the native handler,
even if passed as an extra JavaScript argument.

After independent review `fdea5f67`, the parent ran the reviewed source without
diagnostic changes in a fresh container. The test passed in 79.536 seconds.
All three requests matched. Claude edited the file. The host verified the exact
diff and committed it. A separate Claude session submitted the commit series.
The candidate passed its check. OpenCode requested a revision, so TanStack
blocked integration. Both interview attempts reported failure as expected.
The parent confirmed container removal.
This does not qualify live reasoning, autonomous model authorship, repair, interviews,
isolation, persistence/recovery, deployment or product readiness.
