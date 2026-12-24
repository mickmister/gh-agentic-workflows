# Local host candidate — not qualified for launch

The machine-local host is Node 22.19+ only. It uses genuine Devframe modern HTTP
MCP, not an MCP browser/workerd host. Canonical definitions, contracts, deployment
loader and Pi portability retain their separate gates. See workflow-tools README
for the reviewed disabled dynamic-extension site and Node-only public MCP export.
Private packed-product qualification is separate from safe live launch, which is
not established.

## Explicit storage versions

`workflow-profile.ts:legacyWorkflowProfile` retains version 1 Actions profiles:
required GitHub repository/workflow/installation; separate authority/evidence
buckets, separate credential variable names AND distinct configured credentials;
`dedicated-bucket-credential` and private evidence remain required. Existing v1
objects parse without conversion. No absence of GitHub identity creates a local
principal. No cloud migration occurs during parsing.

Version 2 explicitly uses `storage` with one bucket, exact account endpoint,
normalized disjoint authority/evidence prefixes and derived expiring session-token
credentials. A storage-shaped version 1 object refuses. Actions still requires
GitHub binding on both versions. Local profiles accept only version 2 and an
explicit `kind: local-host`, host UUID and no GitHub identity. The example Actions
configuration now demonstrates version 2; operators retain v1 until they explicitly
provision and live-qualify scoped storage, then author/review a v2 configuration.
Parsing/JWT signing is not evidence of provider IAM enforcement.

## Source/bootstrap and isolation

Local profiles require parent-prepared clean exact runtime and source Git roots,
exact source origin, canonical absolute disjoint runtime/source/home paths with
no symlink components. Home must exist and be exclusive to the trusted host.
Executions clone local source objects into distinct private execution homes.
Node nofollow same-file-handle evidence reads reject nonregular/hardlinked files,
size/time changes, traversal and symlink components. Node does not provide a full
openat2 sandbox: a hostile same-UID process able to rename host root components
is outside this trust model. Full race/security qualification remains outstanding.

An explicit existing source-token variable binds exact repository and branch.
Git network operations receive only ephemeral per-remote git config environment;
the token is not a URL/argument/file. Native checks/workers do not inherit this
network environment, R2 parent credentials or ambient inference credentials.
The parent must qualify actual token repository/branch restrictions; local config
cannot prove provider permissions. No source-token creation or GitHub call occurs
in deterministic tests. Network environment errors must not be printed verbatim.

## Durable lifecycle, expiry and shutdown

`Admission.hostLifecycle` records bootstrap/execution/retention observations apart
from native completion and immutable original delivery. Evidence status is
not-started/partial/unknown/retained. Retained requires verified readback and a
manifest digest, not a prefix locator. Missing host facts are projected unknown.
Authority failure is unresolved. Restart does not adopt, reset or replay attempts.
Composition tests start the actual host/socket against injected host-only durable
records, evidence transport and native execution boundaries. They cover complete
required prefixes/checkpoint and missing/partial evidence; no live inference occurs.
The trusted native launcher reserves one random eight-hex engine identity by
owner-fenced parent CAS before spawning the ordinary pinned Spec Kit CLI. It
sets only that trusted value in `SPECKIT_WORKFLOW_RUN_ID`; it does not use a new
CLI flag or engine patch. A fresh private engine project and absent run paths
are required. A journal CAS conflict, lost ACK, cancellation or existing identity
fails closed: no replacement identity, resubmission, checkpoint adoption or resume.
Final stdout and checkpoint must match the reserved ID. The pinned engine writes
its running checkpoint before shell steps. Failed known-path checkpoints retain
raw hashes and explicit identity-verified-unsettled, identity-mismatch or
unverified-malformed labels, plus execution/runtime/definition bindings. These
labels never establish native completion or grant replay permission. Missing
pre-checkpoint evidence is reported as missing/not-produced.

Restart never adopts/replays. Close explicitly reports restart reconciliation as
not-performed: empty in-memory activity is NOT a durable clean-state proof.
`localShutdownExitCode` therefore returns 1 for not-performed reconciliation even
with empty current-process sets; CLI treats this as non-clean. It does not invalidate
known completed execution/delivery receipts. No namespace listing or registry is
introduced. Trusted prepared runtime/toolchain installations derive from reviewed
pins and frozen dependency integrity; no hostile same-UID or OS byte attestation
is claimed. Ordinary prepared Git roots reject config includes/filter drivers,
external object alternates and tracked/info attributes. Only explicitly supported
local configuration keys are allowed before status/checkout. Hooks/fsmonitor and
clone templates are disabled; operator-owned source mirrors remain trusted.

The host derives one authority/evidence credential set. New admissions require
remaining lifetime to cover bootstrap + execution + retention + clock skew.
No refresh or retry changes uncertain effects. Existing status may fail after
credentials expire; this is not a clean state or authorization to replay. A profile
whose TTL is too short for the full host budget cannot admit work.

Retention uploads an inspectable immutable manifest with exact object SHA256,
size/ETag, completeness and missing reasons; authority retains its locator/hash/ETag.
Required session origins come only from native authority completion, and session
prefixes and exact run checkpoint are verified before completeness. Bootstrap
failure without native origins is incomplete, even if its manifest is retained.

Retention and close have independent finite budgets. A race against an abort
bounds waiting, NOT underlying work: undrained work is reported explicitly and
owned transports are destroyed. Bounded authority observations get an opportunity
before authority shutdown. Socket admissions stop concurrently with business drain.
Client observation cancellation does not itself cancel admitted native intent;
pre-admission/tool work still observes request cancellation. Explicit workflow
cancellation and complete local-host hung-provider integration remain unqualified.

Reserved eventual task: **code blocks not rendered in form description markdown**,
child task-16a.12.7.22.5. No renderer implementation or paid dispatch belongs to
bootstrap. Parent owns target clarification, storage qualification and launch.
