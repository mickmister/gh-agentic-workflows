# Runtime 5: account authorization and directory context

Receiver identity correction: see `REMOTE-RUNTIME-6.md`. Published discovery does **not** return workspace_ref; the receiver binds the hint through the selected immutable record and authenticated manifest witness, preserving the original namespace.

Supersedes runtime-4's App-only/static-workspace startup requirements. This is infrastructure, not implementation or acceptance of the github-ultimate form-description task. No live credentials, GitHub/Actions/S3/model dispatch, application publication, browser integration, or goal-owner integration is established by these controlled tests.

## Startup ABI

From the **attached workspace spawn directory**, invoke:

```sh
node --experimental-strip-types /absolute/runtime/packages/workflow-runtime/src/remote-stdio-main.ts --account-env
```

Prefix this command with the machine's verified `npx varlock` invocation loading `/var/lib/vd/vault/gh-agentic-workflows/.env.schema`. This patch deliberately does not guess the installed Varlock CLI flags.

`DEVFRAME_CONNECTION_JSON` is a non-secret object:

```json
{"version":2,"actor":"github:123","connection":{"binding":{"accountScope":"shared-actions","members":["123"],"deployment":{"repository":"owner/deployment","branch":"accepted","workflow":".github/workflows/workflow-remote.yml","catalog":"agent-workflows/remote-catalog.json"},"runtime":{"repository":"owner/runtime","commit":"<40-hex>","path":"package.json"},"workflows":["development"],"sources":[{"member":"app","repository":"owner/source","branch":"trial"}],"execution":{"model":"<operator-model>","timeoutSeconds":600,"sources":[{"member":"app","repository":"owner/source","branch":"trial","check":["node","--test"]}]}},"storage":{"prefix":"executions/"},"credential":{"kind":"env","name":"DEVFRAME_AGENT_TOKEN"}}}
```

The example is a schema illustration, not installed policy. The actual numeric actor, grants, runtime/deployment pins and model are operator policy. One unchanged connection serves directory-selected contexts; there is no workspace/default engagement/target field. Source grants are standing bounded alternatives, not per-workspace registration. `member` resolves from authenticated manifest paths (currently portable single names, not arbitrary nested paths).

The selected environment variable holds the agent-account classic PAT. No token-prefix heuristic, implicit OAuth fallback, token bytes in identity, or fabricated installation ID. Explicit `{ "kind":"gh-oauth" }` is an optional **local-only** selector; never silently substituted for the requested PAT. Actions requires an environment credential selector. Existing private-file v1 App startup remains supported; contextual private-file v2 is also accepted.

S3 uses `AWS_ENDPOINT_URL_S3`, `AWS_DEFAULT_REGION`, `S3_CACHE_BUCKET`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, optional `AWS_SESSION_TOKEN`. The startup reads the installed pinned published nugs CLI using the existing HOME/XDG configuration and registry unchanged. It runs `workspace context` at realpath spawn cwd, then versioned `workspace/manifest.json` by workspace_ref. No create/attach/select/repair is performed. Missing/conflicting/changed attachment fails. Context is rechecked before invocation authorization and provider requests; changed manifest effect mapping fails rather than dispatching with stale grants.

Receiver `REMOTE_RECEIVER_JSON` uses `{ "version":3,"connection": <same connection object> }`, without actor wrapper. Dispatch adds `engagement` and `workspace_ref` to historical execution/specification_digest/workspace inputs. Receiver independently rediscovers authenticated manifest identity (no named target), checks all hints, numeric actual Actions actor, current `/user`/repository roles and provider facts before CAS claim, and revalidates context/grants at active effect fences. Workflow forwards `DEVFRAME_AGENT_TOKEN`; a custom credential env name requires corresponding trusted workflow forwarding. Existing v1/v2 receiver settings preserve App behavior.

The exact Varlock CLI syntax must be verified against the parent's installed Varlock before root wiring; this patch neither installs nor mutates that configuration.

## Portable identity / consumer migration

Import `remoteExecutionId`, `remoteRecordPrefix`, `remoteRecordKey`, `sameRemoteScope` from `@mickmister/workflow-tools/remote-contract`. These browser-safe helpers are the authority shared by Node storage and record validation. `remoteExecutionId(scope,key)` requires workspace/actor plus either installationId **or** accountScope+engagement+workspaceRef. Account IDs hash `['remote-account-v1',accountScope,engagement,workspaceRef,workspace,actor,key]`; prefix is `<prefix>remote-account-v1/<sha256([accountScope,engagement,workspaceRef,workspace,actor])>/records/`. Token rotation/type is absent. Record keys are `<executionId>.json`.

Historical App IDs remain the exact `remote-v1` workspace/actor/key digest. Paths remain `<prefix>remote-v1/<installationId>/<sha256([workspace,actor])>/records/`. Do not reinterpret App records as account records, fabricate installations, copy writable records across namespaces, or scan buckets for continuation. Browser/goal owners must adopt the portable scope/layout together; repinning alone does not fix their App-only schemas/layout or check producer provenance. Expected Actions workflow/check producer is separate from authorization App identity.

## Git correction and uncertain publication

Spec Kit YAML now invokes the implementer at every integration/correction iteration. Conflicted merges retain MERGE_HEAD and conflicting paths; the agent reads actual original/destination history and files, resolves, commits and submits a complete clean vector. Original submission remains distinct from integrated vector. Both destination ancestry and checkout/base ancestry are checked; resulting checks and independent reviewer inspect every actual commit (`show -m` includes merge parents) and aggregate before delivery. Check/review/integration history is retained. Check/review corrections are real agent work, not verdict fabrication or a TypeScript semantic scheduler.

Push first retains attempted per-repository identity and uses exact destination lease. Authoritative remote-tip readback always precedes conclusions. Only actual Git porcelain's exact per-ref `[rejected] (stale info)` proves unsent rejection; transport errors/missing ACK remain attempted, never retried. A wholly rejected/known-unsent vector can retain old publication facts and enter graph-owned reintegration/check/review under a new vector-specific effect key. Delivered or ambiguous members cannot be rewritten/replayed. Partial delivery plus rejection remains explicit reconciliation work, not atomic rollback or automatic cross-repository recovery.

## Evidence and limits

Controlled tests use actual published pinned nugs, SDK stdio transport, AWS SDK with controlled handler, real local bare Git and the pinned Spec Kit/Pi engine with a synthetic loopback model. No paid/live inference. Native witness resolves an actual textual conflict, receives an independent integrated-review revision, makes a corrective commit in the second repository, checks/reviews again, publishes both refs and retains original/candidate/destination/integrated facts. Separate actual porcelain stale-lease race recovers only after requalification; lost ACK and partial ambiguous publication never resend.

Validation: focused remote/Git suite **30/30** (`/tmp/remote25-r5-allfocused.log`); workflow-tools **104 passed, 1 skipped /105** (`/tmp/remote25-r5-tools.log`); runtime **333 passed, 8 skipped /341**, exit 0, 917840.738391 ms (`/tmp/remote25-r5-runtime.log`, `.exit`); all lint/type-aware checks passed (`/tmp/remote25-r5-check.log`); `git diff --check` passed. Runtime regression began before the final check-feedback fixture adjustment; final focused remote/Git rerun qualifies those final corrections, not an invented second full regression.

Parent owns independent review, browser/goal adaptation, exact installed Varlock wiring, shared connection publication, missing receiving-workflow registration, operational secrets and bounded publication trial. PAT role fixtures do not prove actual repo-ops invitations, live token scopes/rotation, provider IAM/CAS or live check-producer provenance. Managed graph ceilings, immutable admission, no takeover after uncertain claim, and frozen local/webapp behavior remain unchanged.
