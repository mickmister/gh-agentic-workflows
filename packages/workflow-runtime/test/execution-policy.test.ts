import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { executionBudgetSeconds, executionTimeoutMs } from "../../../agent-workflows/qrspi/helpers/execution-policy.ts";
import { modelPolicy } from "../src/pi.ts";

test("production native prompt deadlines cannot silently restore Spec Kit's five-minute default", async () => {
  const names = ["development", "development-review", "goals-intake", "setup", "goals", "questions", "research", "handoff", "workspace", "worker"];
  const definitions = [...names.map(name => `../../../agent-workflows/qrspi/${name}.yml`), "../../../agent-workflows/review.yml", "../../../agent-workflows/bundle-review.yml"];
  const prompts: any[] = [];

  const visit = (node: any) => {
    if (!node || typeof node !== "object") return;

    if (node.type === "prompt" || node.type === "shell" && node.run?.endsWith("run-pi")) prompts.push(node);

    Object.values(node).forEach(visit);
  };

  for (const definition of definitions) {
    const start = prompts.length;

    visit(parse(await readFile(new URL(definition, import.meta.url), "utf8")));
    assert(prompts.length > start, definition);
  }

  assert(prompts.every(step => step.timeout === executionBudgetSeconds));
  const actions = parse(await readFile(new URL("../../../.github/workflows/development-process.yml", import.meta.url), "utf8"));

  for (const job of Object.values(actions.jobs) as any[]) assert.equal(job["timeout-minutes"] * 60, executionBudgetSeconds);
  const setup = parse(await readFile(new URL("../../../.github/workflows/workspace-setup.yml", import.meta.url), "utf8"));

  assert.equal(setup.jobs.setup["timeout-minutes"] * 60, executionBudgetSeconds);
  assert.equal(setup.jobs.setup.steps.find((step: any) => step.id === "author").env.WORKFLOW_MODEL_METADATA, "${{ vars.WORKFLOW_MODEL_METADATA }}");
  assert.equal(executionTimeoutMs(), executionBudgetSeconds * 1000);
  assert.equal(executionTimeoutMs(1000), 1000);
  for (const value of [0, -1, Infinity, NaN, 1.5, executionTimeoutMs() + 1]) assert.throws(() => executionTimeoutMs(value));
});

test("model-specific operator metadata is validated and never claimed as provider discovery", () => {
  const configuration = JSON.stringify({ first: { contextWindow: 64000, maxTokens: 8192, reasoning: true }, second: { contextWindow: 32000, maxTokens: 4096, reasoning: false } });

  assert.deepEqual(modelPolicy("first", configuration), { source: "operator-configured", definition: { id: "first", name: "first", input: ["text"], contextWindow: 64000, maxTokens: 8192, reasoning: true } });
  assert.equal(modelPolicy("second", configuration).definition.maxTokens, 4096);
  assert.equal(modelPolicy("not-configured", configuration).source, "compatibility-default-unverified");
  for (const profile of [null, [], {}, { contextWindow: 100, maxTokens: 200, reasoning: false }, { contextWindow: 100, maxTokens: 20, reasoning: "false" }, { contextWindow: 100, maxTokens: 20, reasoning: false, apiKey: "not-permitted" }])
    assert.throws(() => modelPolicy("first", JSON.stringify({ first: profile })));
  assert.throws(() => modelPolicy("first", "[]"));
});
