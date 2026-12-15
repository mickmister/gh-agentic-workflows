# Remote runtime lane handoff (increment 2)

Owner: task-16a.12.7.25 and linked task-16a.16. Foundation `d8e4a858e9007ad3b94dc8371263595747f7d695` is preserved. This runtime lane edits only `worktrees/gh-agentic-workflows-remote-25`; parent owns integration/publication and the browser/goal lanes. No live cloud/model dispatch, source publication, variable/secret changes, push, release, or Beads writes.

## Connected production entries

- `packages/workflow-runtime/src/remote-records.ts`: Node AWS SDK private S3 conditional authority, maxAttempts=1, bounded stream reads and HTTP timeouts, strict exact scope, conditional create/ETag replace only, no uncertain-write retry/fallback. Authoritative LIST/GET pages of at most 32 records, scoped opaque cursor. Caller-side lost ACK logic stays conservative.
- `packages/workflow-tools/src/remote-stdio.ts`, exported as `@mickmister/workflow-tools/remote-stdio`: genuine Devframe stdio adapter with exactly the six canonical tools, per-call trusted context and cancellation, dynamic packages/shared state/static assets denied. Clean packed bundle includes its entire Node MCP closure. Existing local stdio refusal/local HTTP executor are unchanged.
- `packages/workflow-runtime/src/remote-stdio-main.ts`: configured private agent CLI (`node --experimental-strip-types .../remote-stdio-main.ts /absolute/private-settings.json`), no HTTP service. File must be bounded, plain, non-symlink and mode 0600. `remoteStdioSettings` defines exact JSON; `tokenEnv`, `accessKeyEnv`, `secretKeyEnv`, optional `sessionTokenEnv` are credential variable names, not secrets in tool JSON. `binding`, `actor`, trusted optional `thread`, and `storage` define connection scope. Each invocation constructs a fresh GitHub host/current App user verification.
- NEW `.github/workflows/workflow-remote.yml` accepts exactly `execution` and `specification_digest`, matching `remote-github.ts`. Old receiving workflows/profiles are unchanged.
- `packages/workflow-runtime/src/remote-bootstrap.ts`: minimal trusted installation/connection settings FIRST, bounded exact-ID lookup of approved namespaces, reject ambiguous mappings, verify full record/digest, actual receiving repo/ref/SHA/workflow/actor/attempt plus independently queried GitHub run facts and current App/installation/repo/effect grants. CAS claim before checkout/native work. Independently checkout runtime/source pins, install locked runtime dependencies/Spec Kit, fetch exact admitted definition/resources from deployment, then dynamically load the **pinned runtime's** `remote-native.ts`. No `WORKFLOW_PROFILE_JSON`, no constructed WorkflowProfile, no mutable defaults substituted for admitted settings.
- `packages/workflow-runtime/src/remote-receiver.ts`: unique owner/fence=1 plus spec/context/deadline in existing receipt.result; no expiry takeover, rerun replay, or lost claim ACK ownership from readback. Current authority rechecked before effects. Provider linked from verified actual run, not arbitrary job success. Retained updates preserve fence/provider/spec; completed requires native/independent/delivery evidence.
- `packages/workflow-runtime/src/remote-native.ts`: separate remote development adapter reuses existing native Spec Kit graph, agent session protocol and development source mechanics. It does NOT invoke old whole-profile runner. One admitted source currently supported; explicit reject otherwise. Runtime and definition/resources may be in different repos/commits. Native shell/source checks receive no S3/App/inference credentials. Parent sockets support only native-owned agent turns and bounded development operations. Native completion requires exact checkpoint, independent session prefix verification, checks/review on actual candidate and verified delivery. No completion from a green CI job alone.
- `packages/workflow-runtime/src/remote-retention.ts`: private bounded immutable chunk+manifest readback, max 24 MB/1024 entries. Completed status waits for evidence retention, not diagnostics. Failed invocations explicitly retain partial evidence or unavailable/incomplete status. Hard kill before finalization remains running/unknown (no fabricated terminal).

## Storage layout and shared contract

`remoteRecord` v1 envelope is unchanged. One **optional additive specification field** is new: `execution: {model, timeoutSeconds, sources:[{member,repository,branch,check:string[]}]}`. It is frozen/digested with the specification. Older records without it remain readable through status/evidence/history; they explicitly cannot execute on this new receiver. Never fill old records from today's defaults. `remoteBinding.execution` supplies admission defaults plus standing exact source check/branch grants; execution model/budget defaults may change without retargeting existing records. Source settings must match current effect grants. Duplicate resource paths and mismatched native source vectors fail closed. Browser/goal integrators should consume the exported schema, not reimplement or strip `execution` before computing digests.

`RemoteStorage`: explicit HTTPS endpoint/region/bucket/prefix/workspace/actor/installationId plus private AWS credentials. Namespace helper `remoteNamespace(config)` returns:

```
<prefix>remote-v1/<installationId>/<sha256(stableJson([workspace,actor]))>/
  records/<remoteExecutionId>.json             # unchanged RemoteRecord v1
  native/<remoteExecutionId>/<nativeId>.json   # existing strict internal Admission journal
  evidence/<remoteExecutionId>/<ownerUUID>/chunks/<contentDigest>.json
  evidence/<remoteExecutionId>/<ownerUUID>/manifest-<digest>.json
```

Only `records/` is authoritative discovery; no optional index dependency/global bucket scan. Page cursors bind exact namespace. Scope identity uses workspace+actor digest, not provider ID or browser profile. Native journal is a subordinate private agent/session mechanics record, never a second public admission/dispatch authority. Its internal parent ID differs from remote ID and is retained in `result.native.execution`. Receipt `result.remoteRunner` pins `{owner,fence:1,specDigest,contextDigest,deadline}`; provider identity and claim become immutable on S3 replacement. Remote record `phase` remains attempted after provider linkage; provider/native state is in receipt.

Receiver settings variable **REMOTE_RECEIVER_JSON** is minimal operator connection/grant data, not a per-execution profile:

```
{version:1, connections:[{binding:<remoteBinding>, storage:<RemoteStorage without credentials>}, ...]}
```

Up to 64 approved connection scopes; two workspaces require no variable edits between executions. Exact-ID reads select exactly one match. `REMOTE_APP_USER_TOKEN` must be a current `ghu_` App user token matching dispatched actor; `REMOTE_S3_ACCESS_KEY_ID`, `REMOTE_S3_SECRET_ACCESS_KEY`, optional `REMOTE_S3_SESSION_TOKEN` supply private credentials. Workflow env forwards existing inference settings only to trusted Pi host. No installation-token impersonation or ambient `github.token` bypass. Token rotation/configuration and bucket IAM/conditional/list semantics remain deployment prerequisites. No live credentials were changed.

## Proof and regression diagnosis

- Installed actual repository-pinned Spec Kit with `uv sync --project toolchains/spec-kit --frozen --python 3.12.16 --no-dev`; no new Python orchestration/global installs.
- All remote tests from repository root: **17 passed**, including real canonical/MCP/browser proof, actual signed AWS SDK requests with controlled private HTTP/storage, fresh-instance bounded discovery, two workspace isolation, conditional stale/lost ACK/read-after-commit, revoked grants/provider/digest negatives, workflow-input/production-bootstrap/checkout/native-call/private-manifest witness, precise stdio setup failures.
- Real native test uses actual pinned Spec Kit/Pi and synthetic loopback model only; private local bare Git receives fixture candidate. Separate runtime/deployment closure, independent sessions, actual check/review/delivery and fenced terminal receipt are verified. No live source publication or model inference acceptance.
- Clean packed candidate test runs actual prepack/build/bundle, extracts shipped files into temp directory without node_modules and performs genuine stdio SDK handshake, six-tool listing and read. No HTTP server.
- `pnpm run check`: pass, including all root lint/type-aware packages. Package build/bundle also pass through packed proof.
- Earlier package 98/1/1 failure: with pinned Spec Kit installed, final full package suite **101 pass, 0 fail, 1 skip** (102 total). Isolated local-host test also passes on an archived pristine supplied base `48abe1ddc0e86bce85c1599cee5dedf1dc97aac4` using identical pinned dependency/toolchain symlinks. The missing native toolchain was environmental, not a demonstrated code regression.
- Earlier failing native subsets (`development-spine`, `workflow-native`, hosted `workflow-cli`, `local-review`): **25/25 pass** after native install. Full root runtime rerun: **321 pass, 0 fail, 8 skip / 329 total**, exit 0, 807 seconds. That run included the initial three new runtime storage/receiver cases (shell glob frozen at launch); the subsequent complete 17-test remote run also covers the later native/bootstrap/setup additions. No remaining failure needs a clean-base reproduction. The first 240-second attempt was timed out, not called a suite result.

## Remaining qualification / live blockers

This is a connected production runtime source candidate, not whole-feature/live-provider acceptance. Real S3 conditional/list/IAM semantics and GitHub App deployment permissions/token refresh require separate controlled deployment acceptance. Current generic managed catalog execution and multi-source development explicitly reject; only development is qualified here. Historical reads remain supported. Receiver attempt >1 is refused rather than replaying uncertain source/native effects. Hard worker termination may leave retained active claim and partial native journal; operator read-only reconciliation is required, not lease takeover.

The production bootstrap has a controlled-effects witness and native adapter has a real engine witness, but no live GitHub checkout+Actions+private S3 run is claimed. Browser/thread/response-action wiring and native goal reconciliation/wakes belong to sibling lanes; no edits were made there. Deferred exact-origin diagnostic interview/analyst coverage remains separate; this receiver adds no diagnostic critical-path gate and does not fabricate an originating-session interview. Parent must independently review actual integrated tree and production origin/connection composition before accepting task completion.
