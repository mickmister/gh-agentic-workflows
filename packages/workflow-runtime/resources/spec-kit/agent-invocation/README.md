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
`session_ref` input. Empty schema permits ordinary nonempty prose; declared JSON
schema validates shape, not approval, and a valid rejection is normal data.
Schemas preflight before attempted inference. General JSON results (including
false, scalar, array and null) are supported. `validation` is `not-requested`,
`valid`, or `invalid`; invalid JSON/shape retains normal native completion, text,
handle and bounded error. The workflow may explicitly author a same-session repair
with a new key; no repair or approval interpretation is automatic.

Inline output is additionally bounded by the actual serialized 256000-byte record
and response envelopes, not independent field character limits. Both compact
pre-dispatch reservation and inline-versus-overflow selection budget an origin's
future active/acquisition fields and maximal supported session-head byte-count
width using actual encodeRecord serialization. Its immutable primary output cannot
consume space needed by later continuations. A non-origin child does not reserve
invented mutable session metadata. Before attempted dispatch, the service reserves
a conservative compact completion (including escaped diagnostics); a request that cannot support it refuses while known-unsent. After
normal native settlement, full completion is serialized against both envelopes.
If it cannot fit, or text exceeds 128000 UTF-8 bytes, `output-status: overflow`
retains empty unavailable `text`, null inline `result`, exact text/result JSON byte
counts and SHA-256 digests in `output-evidence`, plus native identity/prefix metadata
on the child completion. It does NOT mean empty successful prose or a null model
answer. `validation` remains the independently computed schema outcome (including
valid output too large to inline). Raw output remains in private native transcript/
capture, not in admission. Identical replay returns the same bounded factual
outcome without inference; a new authored same-session turn may request a shorter
answer. Inline outputs have `output-evidence: null`; ordinary prose cannot be empty.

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
native identity, one current user turn, requested model, normal settlement and
nonempty current text. Parent deadline/cancellation/output bounds apply. The public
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
