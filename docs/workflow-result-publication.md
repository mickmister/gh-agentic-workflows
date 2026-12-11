# Workflow results and report publication

Owners: `task-16a.12.4` (role results) and `task-16a.12.3` (publication).

## Machine-readable final responses

Development implementers, reviewers and testers must return their result JSON in
one `<final-response>...</final-response>` pair. Prose outside the pair is allowed.
The JSON has the same role schema as before. Do not use Markdown fences inside the
pair. Encode literal `<` inside JSON strings as `\u003c`, including strings that
describe the framing tags. Do not XML-escape JSON characters: this is a delimited
JSON envelope, not an XML document parser.

The host reads the final assistant text only. It rejects missing, duplicate,
out-of-order or malformed tags and invalid JSON before recording a validated role
result. The existing byte bound, candidate/schema checks, explicit paths and
environment checks still apply. A parsed answer is not proof that a role completed
its evidence settlement or that its candidate was accepted.

The shared parser also accepts tagged results for intake, setup and review authors.
Those existing consumers and historical publication-recovery readers retain their
whole-response JSON/fenced-JSON compatibility. New mini-workflow prompts request
tagged JSON. Canonical methodology workers still return their required report text;
native graph outputs and smoke workflows retain their own contracts. Historical
archives are not rewritten. Only the development role boundary now requires tags.

## Report publication

`Documents.save()` uses the published, pinned nugs CLI. It allows at most three
upsert attempts with 250 ms then 500 ms backoff for recognized transient transport
or remote-ref contention errors. Exit 1 alone is not a retry classification.
Conflicts, invalid inputs and authorization failures are not blindly retried.

After a failed write or readback, the host reads the current remote document:

- Exact intended content: return its verified version/snapshot without another
  write. This handles a lost write acknowledgement.
- The original expected version, or confirmed absence for a create: another write
  is allowed only for a recognized transient error and within the attempt budget.
- Different content/version: stop for reconciliation. Do not adopt a new expected
  version automatically. If the read itself fails, stop without another write.

All attempts, readback and backoff share one 180-second operation ceiling, clipped
to the caller's remaining deadline. Initial and deferred development publication
also receive an absolute invocation deadline. Cancellation terminates the owned
CLI/Git process group. The review CLI is invoked once; its document-write transport
uses the same policy, rather than replaying the entire publication or workflow.
Published nugs retains its own expected-version and Git reconciliation semantics;
these checks do not claim atomic CAS or exactly-once execution.

Bounded, credential-redacted stdout/stderr, exit status and retry-attempt details
go to private publication diagnostics. Actions gets a compact failure notice.
Private diagnostics are retained for recovered transport failures too. They are
not authored Documents or Actions workflow artifacts.

Diagnostic callbacks share the owning signal/deadline and cannot hold publication
open indefinitely. Their S3 preflight, upload and streamed readback receive that
signal. Workspace and assessment callers also have execution-scoped private sinks.
After cancellation, captured subprocess observations remain attached privately to
the original reason for the caller's failure record. Final error archival has an
explicit five-second cleanup budget; archival failure never replaces the primary
error and does not grant authority to repeat a document or source write.

Native-capabilities run `46797420215` delivered source before its initial nugs
upsert exited 1. Its original underlying cause was not retained and is still
unknown. Deferred analysis later published the review. The retries do not establish
that the historical failure was transient. A later reporting failure still retains
known delivery; it never authorizes model replay, another Git push or rollback.
