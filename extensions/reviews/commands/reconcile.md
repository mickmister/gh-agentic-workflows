---
description: Continue from validated human feedback without replaying specification
---
# Reconcile human feedback

Input: $ARGUMENTS

After an actual human submission, use the shared workflow_operation API to select
sdd-review-continue at the SAME engine revision as the original checkpoint.
Inputs: operation "continue", the 64-hex checkpoint identity, and the immutable
response pin {resource,version_kind,version,snapshot}. Use a fresh stable requestId
for this continuation and retain its run handle. Do not run the start workflow.

The workflow validates current request/member revisions, exact submitted form,
reviewer authority and specification bytes before inference. It preserves the full
response for core clarification reconciliation. A workflow-local conditional
claim fences competing continuations; uncertain claims require inspection, not
retry with a different ID. It is not permission to replay an interrupted model.

The graph proposes a plan only when the reconciliation reports clear requirements.
Conditions, conflicting choices and requests for discussion must stay unresolved.
Planning readiness is not approval of content or permission to change source.
The pilot retains unresolved feedback as needs-discussion and does not yet author
a follow-up form automatically. Return exact artifact/result references and limits.
