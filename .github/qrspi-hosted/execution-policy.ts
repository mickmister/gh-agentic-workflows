import { assert } from "./core.ts";

// Match the six-hour Actions job ceiling. Native prompt steps must specify this
// ceiling explicitly: pinned Spec Kit otherwise defaults to just 300 seconds.
export const executionBudgetSeconds = 6 * 60 * 60;
export function executionTimeoutMs(shorter?: number) {
  const milliseconds = shorter ?? executionBudgetSeconds * 1000;
  assert(Number.isSafeInteger(milliseconds) && milliseconds > 0 && milliseconds <= executionBudgetSeconds * 1000,
    "Execution timeout must be positive and no greater than the six-hour outer budget");
  const deadline = process.env.WORKFLOW_EXECUTION_DEADLINE;
  if (deadline === undefined) return milliseconds;
  const remaining = Number(deadline) - Date.now();
  assert(Number.isSafeInteger(Number(deadline)) && remaining > 0, "Workflow execution deadline exceeded");
  return Math.min(milliseconds, remaining);
}
