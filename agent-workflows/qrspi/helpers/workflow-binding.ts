import { assert } from "../../../packages/workflow-runtime/src/validation.ts";

export type Pin = {
  resource: string;
  version_kind: "git-blob";
  version: string;
  snapshot: string;
};
export type Receipt = {
  resource: string;
  version: string;
  snapshot: string;
  reviewer: string;
};
export type Binding = {
  workspace: string;
  workspace_ref: string;
  process: string;
  bead: string;
};
export type Awaited = {
  request: Pin;
  config: Pin;
  artifact: Pin;
  form: Pin;
  artifactName: string;
  requestId: string;
  approvalOffered: boolean;
  // Distinct informed choice for an unverified round, never an unresolved-finding waiver.
  approvalChoice?: "approve" | "approve-unverified";
};
export type Checkpoint = {
  binding: Binding;
  artifacts: Record<string, string>;
  pins: Record<string, Pin>;
  awaiting: Awaited;
  setup?: unknown;
};

export function admissionIdentity(receipt?: Receipt) {
  if (!receipt) return { start: true };

  const match =
    /^(review-requests\/[A-Za-z0-9][A-Za-z0-9_-]{0,159})\/responses\/[A-Za-z0-9][A-Za-z0-9_-]{0,159}\.json$/.exec(
      receipt.resource,
    );

  assert(match, "Invalid response receipt path");

  // One admission for the awaited request, not for each retry envelope, snapshot,
  // reviewer or response ID. An uncertain response can never be bypassed by a
  // second submission for the same gate.
  return { request: match[1] };
}

export function checkScope(
  cp: Checkpoint,
  binding: Binding,
  request: any,
  response: any,
  receipt: Receipt,
  reviewers: string[],
) {
  assert(
    JSON.stringify(cp.binding) === JSON.stringify(binding),
    "Checkpoint binding mismatch",
  );
  const a = cp.awaiting;

  assert(
    receipt.resource ===
      `review-requests/${a.requestId}/responses/${response.id}.json`,
    "Wrong response resource",
  );
  assert(
    response.kind === "review-response" &&
      response.reviewer === receipt.reviewer &&
      reviewers.includes(receipt.reviewer),
    "Unauthorized reviewer or draft",
  );
  assert(
    request.workspace === binding.workspace &&
      request.bead_id === binding.bead &&
      request.thread === `threads/${binding.bead}`,
    "Wrong workspace/thread/Bead",
  );
  const p = request.process;

  assert(
    p?.kind === "qrspi" &&
      p.id === binding.process &&
      p.workspace_ref === binding.workspace_ref &&
      p.thread_id === request.thread &&
      samePin(p.config, a.config),
    "Wrong process/config binding",
  );
  assert(
    response.request.id === a.requestId &&
      response.request.version === a.request.version &&
      response.request.snapshot === a.request.snapshot,
    "Stale request response",
  );
  assert(
    request.members.some(
      (m: any) => m.kind === "document" && samePin(m.target, a.artifact),
    ),
    "Artifact not in request",
  );
  assert(
    request.members.some(
      (m: any) => m.kind === "form" && samePin(m.dsl, a.form),
    ),
    "Form not in request",
  );
  assert(
    !response.comments.some((c: any) => c.kind === "feature-comment"),
    "App feature feedback cannot continue content execution",
  );
  const form = response.forms.find((f: any) => samePin(f.dsl, a.form));

  if (response.forms.length === 0) {
    assert(response.comments.length || response.progress.length, "Empty submitted feedback");

    return { approval: false, response };
  }

  assert(
    form && response.forms.length === 1 && ["discussion", "approved-next-steps"].includes(form.intent),
    "Wrong content decision form or intent",
  );
  const decision = form.answers.decision;

  // Notes/progress submitted without a decision are discussion, not lost feedback.
  if (decision === undefined) return { approval: false, response };

  assert(
    decision &&
      typeof decision === "object" &&
      ["approve", "approve-unverified", "revise", "discuss"].filter((k) => decision[k] === true)
        .length === 1,
    "Ambiguous decision",
  );
  const approval = decision.approve === true || decision["approve-unverified"] === true;

  assert(!approval || (a.approvalOffered && decision[a.approvalChoice ?? "approve"] === true), "Approval was not offered");

  return { approval, response }; // Keep ALL choices/notes; never reduce feedback to a top-level intent.
}

export function samePin(a: any, b: Pin) {
  return (
    a?.resource === b.resource &&
    a?.version_kind === b.version_kind &&
    a?.version === b.version &&
    a?.snapshot === b.snapshot
  );
}
