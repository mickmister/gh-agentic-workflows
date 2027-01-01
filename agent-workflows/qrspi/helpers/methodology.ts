import { parse, stringify } from "yaml";
import { assert } from "../../../packages/workflow-runtime/src/validation.ts";

export function validateSeed(seed: any) {
  assert(
    seed &&
      Object.keys(seed).sort().join(",") ===
        "collection_id,dolt_commit,engagement,schema_version,workspace,workspace_ref",
    "Invalid native handoff fields",
  );
  assert(
    seed.schema_version === 1 && /^ws-[a-f0-9]{32}$/.test(seed.workspace_ref),
    "Invalid native stable workspace identity",
  );
  assert(
    typeof seed.engagement === "string" &&
      seed.engagement.length > 0 &&
      seed.engagement.length <= 200 &&
      typeof seed.collection_id === "string" &&
      seed.collection_id.length > 0 &&
      seed.collection_id.length <= 200,
    "Invalid native engagement/collection",
  );
  assert(
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/.test(seed.workspace) &&
      /^[0-9a-v]{32}$/.test(seed.dolt_commit),
    "Invalid native workspace/checkpoint",
  );

  return seed;
}

export function slug(value: string) {
  assert(/^[a-z0-9][a-z0-9-]{0,79}$/.test(value), "Invalid process slug");

  return value;
}

export function frontmatter(text: string): Record<string, any> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);

  assert(match, "Missing YAML frontmatter");
  const result = parse(match[1]);

  assert(result && typeof result === "object", "Invalid frontmatter");

  return result;
}

export function approve(text: string) {
  const fm = frontmatter(text);

  assert(
    fm.status === "draft" || fm.status === "replan-draft",
    "Artifact is not awaiting approval",
  );

  return text.replace(
    /^(---\r?\n)[\s\S]*?\r?\n---/,
    (_match, opening: string) =>
      `${opening}${stringify({ ...fm, status: "approved" }).trimEnd()}\n---`,
  );
}

export function validName(name: string) {
  assert(
    name.length <= 400 &&
      name.split("/").length <= 8 &&
      /^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.md$/.test(name),
    "Unsafe artifact path",
  );

  return name;
}

export function acceptEdits(
  before: Record<string, string>,
  edits: Record<string, string>,
) {
  assert(
    edits &&
      typeof edits === "object" &&
      !Array.isArray(edits) &&
      Object.keys(edits).length <= 32,
    "Missing authored artifacts",
  );
  const result = { ...before };

  for (const [name, text] of Object.entries(edits)) {
    validName(name);
    assert(
      typeof text === "string" && text.length > 0 && text.length < 128000,
      "Invalid artifact bytes",
    );

    if (name.startsWith("reviews/") || name.startsWith("feedback/")) {
      assert(
        text === before[name],
        "Agent cannot forge or rewrite host-owned review/feedback evidence",
      );
      continue;
    }

    if (name === "config.md") {
      assert(
        text === before[name],
        "Agent cannot silently change selected config",
      );
      continue;
    }

    if (
      before[name] &&
      /^---\r?\n/.test(before[name]) &&
      frontmatter(before[name]).status === "approved"
    )
      assert(
        text === before[name],
        "Agent attempted to mutate approved artifact",
      );

    if (/^---\r?\n/.test(text))
      assert(
        frontmatter(text).status !== "approved" || text === before[name],
        "Agent cannot fabricate approval",
      );

    result[name] = text;
  }

  return result;
}

export function config(route: string, model: string) {
  assert(
    ["full", "quick", "full-plus-ux"].includes(route),
    "Unsupported route template",
  );
  const steps =
    route === "quick"
      ? ["goals", "questions", "research", "plan", "implement", "test"]
      : [
          "goals",
          "questions",
          "research",
          "design",
          "phasing",
          ...(route === "full-plus-ux" ? ["ux"] : []),
          "structure",
          "plan",
          "parallelize",
          "implement",
          "integrate",
          "test",
        ];

  return `---\n${stringify({ created: new Date().toISOString().slice(0, 10), pipeline: route === "quick" ? "quick" : "full", second_reviewer: false, route: steps, verifier_enabled: true, scope_tagger_enabled: true, visual_fidelity_required: false, ...(route === "quick" ? { question_budget: 5 } : {}), model_routing: { "extra-low": "none", low: { vendor: "hosted", model }, medium: { vendor: "hosted", model }, high: { vendor: "hosted", model }, "extra-high": { vendor: "hosted", model } }, default_tier: "medium" })}---\n`;
}

export function validateReviewTarget(
  artifacts: Record<string, string>,
  target: string,
  approvalOffered: boolean,
) {
  // Read-only projection of QRSPI's documented artifact gates, NOT a transition
  // table or scheduler. The orchestrator chooses work; this refuses bypasses.
  const outputs: Record<string, string> = {
    goals: "goals.md",
    questions: "questions.md",
    research: "research/summary.md",
    design: "design.md",
    phasing: "phasing.md",
    structure: "structure.md",
    plan: "plan.md",
    parallelize: "parallelization.md",
  };
  const route = frontmatter(artifacts["config.md"]).route;

  assert(Array.isArray(route), "QRSPI config has no route");

  if (target === "intake.md") {
    assert(
      !approvalOffered &&
        (!artifacts["goals.md"] ||
          frontmatter(artifacts["goals.md"]).status !== "approved"),
      "Intake is discussion-only before Goals approval",
    );

    return;
  }

  if (!Object.values(outputs).includes(target)) {
    validName(target);
    assert(!approvalOffered && artifacts[target], "Discussion documents cannot offer phase approval");

    return;
  }

  const index = route.findIndex((step: string) => outputs[step] === target);

  assert(
    index >= 0,
    "Target has no supported QRSPI authored-artifact gate; pause on an existing artifact instead of inventing execution completion",
  );

  for (const step of route.slice(0, index)) {
    const name = outputs[step];

    assert(
      name &&
        artifacts[name] &&
        frontmatter(artifacts[name]).status === "approved",
      `QRSPI prerequisite not approved: ${step}`,
    );
  }

  assert(artifacts[target], "Missing target artifact");

  if (approvalOffered)
    assert(
      ["draft", "replan-draft"].includes(frontmatter(artifacts[target]).status),
      "Target is not awaiting phase content approval",
    );
}

export function validateSetupAction(text: string) {
  assert(
    typeof text === "string" && text.length < 64000,
    "Invalid setup action size",
  );
  const action = parse(text);

  assert(
    action?.runs?.using === "composite" && Array.isArray(action.runs.steps),
    "Setup must be a composite action",
  );
  // Setup is trusted caller-opted-in project code, not a general shell sandbox.
  // Keep forbidden legacy bootstraps, telemetry publication and agent dispatch
  // out of this first-party execution path even when a recipe suggests them.
  assert(
    !/\bpython(?:[23](?:\.\d+)?)?\b|upload-artifact|\b(?:acpx|pi-acp|opencode|claude|codex)\b|\bgh\s+workflow\b/i.test(
      text,
    ),
    "Setup contains forbidden legacy execution, agent dispatch or Actions artifacts",
  );

  return action;
}

export function setupGate(plan: { required: boolean }, outcome: string) {
  assert(
    !plan.required || outcome === "success",
    "Required project setup failed; dependent work blocked",
  );
}
