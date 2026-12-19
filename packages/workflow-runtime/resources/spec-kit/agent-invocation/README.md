# Native agent invocation candidate

Spec Kit installs this ordinary package with `workflow add <directory> --dev` and
schedules it through native `type: workflow`. It is opt-in maintained source, not
a production admission switch or a released package.

Inputs are scalar references: `execution_ref`, `invocation_key`,
`logical_generation`, `harness` (currently `pi`), `model`, `prompt_ref`, optional
`session_ref`, `result_schema_ref`, `tool_policy_ref` and `payload` (empty defaults).
The bounded payload is hashed with request identity and appended deterministically
as a labeled JSON string after admitted prompt bytes in the current user turn.
Shared harness/session identifiers are neutral; only the configured Pi adapter is
supported, and others explicitly refuse before dispatch.
Outputs are `session-ref`, `text`, `result`, `validation`, `validation-error`,
`output-status`, and `output-evidence`. The pinned native engine only
permits hyphenated safe output identifiers, so `session-ref` maps the service's
`session_ref` JSON field. Consumers pass it explicitly into the next child's
`session_ref` input. Results are submitted ONLY through authenticated
`agent_result_submit` with `{key:"primary",payload:<object>}`. Final assistant
prose/JSON is commentary and is never parsed as a result. The workflow-owned
schema is validated before sealing; useful errors allow correction with the same
key. No schema means an object payload, conventionally `{summary:"text result"}`;
no fields are guessed from final prose. Scalar/array/null payloads are not supported
by the shared v1 protocol. Shape validation is not approval; a valid rejection is
normal data. `result-receipt` is the exact seal receipt.

Each invocation has an independent AgentResult binding, even on a resumed native
session. Its context digest binds actual actor, parent execution and immutable
admission (including source pins, authored context and prompt/schema/policy hashes).
Its seal is CAS-retained in authority-backed private admission storage, with exact
readback before acknowledging. Same-key identical intent reconciles the receipt;
changed sealed intent conflicts. Submission and task calls are serialized; all task
effects are denied after sealing, while receipt reconciliation stays available.
After receipt, stop. No source/shell/delegation capability is granted by submission.

Schemas preflight before attempted inference. `validation` is `not-requested` for
a sealed schema-free object, `valid` for a schema-valid sealed object, or `invalid`
when no receipt exists. Missing submission is pending/incomplete, even when final
JSON would validate. A settled native history can be retained separately from
result completion; duplicate retrieval never infers approval or permission to
replay task work. Failures after sealing preserve the durable result but do not
claim missing native evidence verified or release uncertain session ownership.

Submission payloads, requests and authority records have no application byte quota.
The sealed object and receipt remain exact even when stdout commentary is verbose.
Commentary above 128000 UTF-8 bytes uses `output-status: overflow`: empty inline
`text` plus exact text/result byte counts and digests, while the submitted `result`
is preserved. Complete commentary remains in private native transcripts; this
preview policy does not invalidate a valid submission. Consumers must check the
sealed payload, matching receipt and validation independently of `output-status`;
overflow alone is not submission failure, and does not repair a missing or invalid
seal. Process stdout/stderr spool to complete private logs. Source/Git/check evidence exposes offset/length character
windows with explicit next/total metadata. Identical retrieval never replays work.
Current JSON authority consumers still materialize complete objects in memory;
OS, S3, pinned engine and provider limits remain external constraints, not promises
of unlimited resources. Post-run evidence receipts include measured storage usage
and readback completeness; reporting failures do not erase verified delivery.

`scripts/invoke.ts` uses Node built-ins only. Trusted host configuration supplies
`WORKFLOW_TOOL_SOCKET` and `WORKFLOW_TOOL_TOKEN`, never graph inputs. The authenticated
server routes to canonical `agent_invoke` in workflow-tools definitions, bound to
one trusted native-workflow execution. Ordinary worker contexts are denied even
if they can guess an execution reference; worker Pi tools do not expose invocation
or delegation. Do not share the native-parent socket with workers.

The injected host resource resolver MUST resolve only the parent's admitted pinned
resource closure, not caller CWD. The service checks pin/path and hashes bytes but
this callback precondition is not an implemented production manifest resolver. The host's tool factory must validate explicit
policy data against its operator ceiling; a role/key/model never selects permissions.
Each continuation receives a fresh tool factory and token. Native shell is not a
sandbox or credential isolation boundary.

Invocation identity is parent execution + authored key + logical business generation.
Request identity binds model/harness, source context and pinned resource hashes,
not the changing recovery fence. Completed identical calls reuse retained results;
changed requests conflict and uncertain attempted turns refuse replay. Session refs
are opaque handles to origin admissions; native paths never cross this interface.
Session active/head CAS lives in that same admission record. Primary results remain
immutable. Verified completion head metadata is retained immutably on the child.
A current-authority duplicate reconciles matching origin.active via CAS after exact
native prefix verification, including lost release responses, without inference.
Historical completed retrieval proves advancement through immutable completion
links and returns the original result without reading a later turn's live prefix
or modifying its active owner. Conflicting active children and uncertain attempted
turns never release. A losing
known-unsent request can retry the same identity after contention. Partial session
acquisition by that same known-unsent child resumes with a child-phase CAS election;
there is no lock stealing. Acquisition carries a unique token and revalidates the
child after the origin CAS. If a same-key winner completed meanwhile, only that
completed child's exact reacquisition can roll back to the proven unchanged idle
head; a later owner's lock is never released. Lost acquisition responses recover
only by exact token, while lost attempted responses remain uncertain. Late disconnect/deadline/fence loss does not erase factual
completion; stale authority cannot release session ownership or authorize effects.
Portable restoration is not delivered.

The host adapter uses existing configurePi, pinned launcher/retry extension,
NativeCapture, verifyNative and scoped serveTools. It checks exact prior prefix,
native identity, one current user turn, requested model and normal settlement.
Current commentary may be empty, including native terminal `content: []`.
Parent deadline/cancellation/output bounds apply. The public
shell timeout is an explicit finite transport envelope (2147480 seconds), not the
methodology budget. Pi preflights parents beyond its supported timer envelope
(2147470000ms remaining); it never resets the absolute parent deadline. The client
uses exec so an outer native timeout disconnects the server. Tools receive host
cancellation, recheck authority before entry, and are monitored for fence loss.
Shutdown allows 1 second for callback settlement; an uncooperative callback yields
`UnresolvedToolEffects`, closes transport, retains attempted/busy state, and is NOT
claimed terminated. Hosts must supply cooperative bounded handlers; JavaScript
cannot forcibly contain arbitrary in-process callbacks. POSIX owned
process groups are not containment of escaped descendants or supervisor SIGKILL.
Active workflow-entry integration, portable recovery and application dogfood remain
later milestones; this package alone does not qualify production execution.
