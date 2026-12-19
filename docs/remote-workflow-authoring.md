# Remote workflow authoring (unreviewed local proposal)

The selected remote MCP/CLI adapters expose nine methods: `workflow_list`,
`workflow_describe`, `workflow_validate`, `workflow_run`, `workflow_status`,
`workflow_evidence`, `workflow_read`, `workflow_write`, `workflow_publish`.
Authoring uses the actual `managedRemoteCatalog` in `remote-github.ts`, not
`deployment.ts`. This proposal is not live acceptance or historical delivery.

## Parent activation

A trusted selected connection must explicitly set an authoring binding, for example
`{"member":"deployment","root":"agent-workflows/authored","policy":"explicit"}`.
The member is a selector for the existing deployment repository, never a source
repository or arbitrary API. Only explicit publication is supported. Both runtime
hosts supply `validateRemoteDraft` and the existing private S3 adapter. Custom
hosts must supply both a pinned validator and an atomic `AuthoringStore`, otherwise
authoring fails closed. Ordinary source-worker capability sets are unchanged;
parent authoring is not an ordinary source operation.

Prepare own frozen pnpm and `toolchains/spec-kit` dependencies. The pinned native
API bridge calls validation and dependency input binding only, never execution.
Parent must independently review the exact local checkpoint and merged source,
activate the merged selected runtime and exercise actual MCP read/write,
draft validation and publication before reporting live support.

## Interface

* `workflow_read({workspace,workflow})`: descriptor and catalog-ordered complete
  resource closure at one immutable deployment commit, subject to standing grants.
* `workflow_write({workspace,repo,files,registration?})`: each file has `path`,
  `text`, and mandatory `expected`. An edit requires the exact deployment commit;
  `null` is create-only. Supply the entire closure in catalog order. Registration
  supplies `{descriptor,definition,resources,execution}` with native-read execution
  and at most the `agent-invoke` capability, without changing existing entries.
  Every registration file must be create-only.
* The write response contains `branch` and `commit` compatibility fields. **These
  are private draft locators/version tokens, not a Git branch or Git object.**
  The full draft digest in the locator binds content and scope; the 40-character
  version must match it. No original Git object/tree identity is asserted.
* `workflow_validate({mode:"draft",workspace,repo,branch,commit})`: load that exact
  immutable private draft, check catalog/native interfaces, complete resource
  references and capability ceiling, then validate with pinned Spec Kit. Every
  referenced result schema is JSON-parsed and compiled using runtime's declared
  Ajv 8.17.1 with `strict:true,allErrors:true`, before any publication effects;
  schemas remain optional. Returns
  `{valid:true,draft:{branch,commit}}`, not a fictional Git definition pin.
  The separate flat execution-intent form still returns `{valid:true,resolved}`.
  Mixed and nested shapes reject before service invocation.
* `workflow_publish({workspace,repo,branch,commit})`: revalidates the exact draft,
  creates only its validated Git bundle, conditionally claims a private publication
  fence, then performs at most one non-force deployment update. Returns state,
  explicit activation requirements and an immutable definition when a candidate
  is known. An uncertain fence readback may return no definition.

## Durability, privacy and authority

Draft and effect records use typed private S3 objects under the existing exact
actor/workspace/account-or-installation namespace, separated into
`authoring/drafts` and `authoring/effects`. Conditional create uses no SDK retry.
Draft identity additionally binds selected deployment repository/branch/catalog,
authoring policy, base and complete content. No draft payload, actor metadata,
runtime/session/log payload or credentials is stored in Documents or draft Git
refs. Only validated workflow source and generated catalog registration become
Git publication content; commit messages contain no private draft metadata.

Identical draft writes reconcile via exact private readback. Concurrent publishers
may prepare unreferenced Git objects, but only the winner of the atomic effect
claim can update the target. Lost fence acknowledgements and all later calls
perform read-only reconciliation, never a second target mutation. A moved target
requires a new draft; a non-force update cannot discard intervening commits.
Published ancestry can resolve a lost target acknowledgement. A claimed fence
without a confirmed target remains uncertain; no automatic retry/force overwrite.
No new scheduler, receiver or admission Actions job is introduced.

Publication does not add a workflow to standing execution grants, change native
capabilities/source grants, or change running immutable pins. Trusted operators
must explicitly activate new workflow identities separately.

## Security restrictions and real limits

Authoring supports only native-read graphs invoking `agent-invocation` with empty
`{role:"reader",allowed:[]}` policies. Shell steps, executable resource escapes,
source-write graphs, `.github`, `.gitmodules`, hidden/private/control paths,
path-prefix collisions and arbitrary GitHub APIs are denied. The catalog changes
only through coherent generated registration. Missing/stale versions reject.
These are authority/interface restrictions, not workload quotas.

No new workload file-count, text-byte or validation-time ceiling is imposed.
Finite Node/Python memory, OS process/argument limits, pinned Spec Kit semantics,
provider GitHub Contents/Git Trees/compare API limits, S3 object limits and
configured execution deadlines still exist; this does not claim unlimited
execution. Provider truncation/size failures must fail closed, not authorize
partial publication. Tokens remain trusted host environment/storage material,
never tool inputs, receipts or diagnostic messages.

## Evidence and recovery

Recovered source is a new unreviewed proposal, derived only from confirmed
successful writes in implementer origin
`caf5a550e3b5386669a64069b00c646c3744054496d4bc0e094f7ab003bdd512`.
The old base was preserved and three-way integrated onto the corrected base.
The failed replacement call was excluded; later confirmed full writes recovered
its useful fix. Historical reviewer findings informed new checks but convey no
approval. Private provenance and check logs stay in the team evidence directory.
Controlled GitHub/S3 fixtures and official MCP transport tests are local behavior
evidence, not paid/live GitHub, S3 or MCP acceptance.
