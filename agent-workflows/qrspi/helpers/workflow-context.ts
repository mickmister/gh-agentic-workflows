import { developmentContext } from "./development-context.ts";

export function workflowContext(seed: unknown) { return developmentContext(seed, 2); }

export function selectWorkflowContext(workspace: string, engineCommit: string, env = process.env) {
  env.DEVELOPMENT_OPERATION = "run";
  env.DEVELOPMENT_ENGINE_COMMIT = engineCommit;
  env.REVIEW_WORKSPACE = workspace;
  env.DEVELOPMENT_DEFAULT_CONTEXT = "false";
}
