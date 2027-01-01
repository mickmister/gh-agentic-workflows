# Parent-only offline native composition

`compose.ts` joins the reviewed implementation and reviewer lanes in **one**
existing TanStack develop definition, one round, with an in-memory native journal.
No PostgreSQL, new engine, CLI enablement, credential adapter or product task.
Workers must not run this entry. Independent review of the complete changed path
is required before parent execution. Native success is not claimed by team tests.

## Authorship and exact data flow

Trusted fixture setup creates a disposable source baseline. The real provisioner
makes a separate task cwd and private staging ref at that base. Inside the native
implementation step, **trusted fixture code authors and commits** a one-line
change. Claude does not author/edit it: the public SDK is asked only to submit the
actual run/repo/base/commit Changes via existing `submit_implementation` MCP.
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
Stdout success is exactly `compose-develop:revise-blocked-cleanup-ok`; failure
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
This does not qualify live reasoning, model authorship, repair, interviews,
isolation, persistence/recovery, deployment or product readiness.
