import { assert } from "./validation.ts";

export function checkExecutionDeadline() {
  const deadline = process.env.WORKFLOW_EXECUTION_DEADLINE;

  assert(deadline !== undefined && Number.isSafeInteger(Number(deadline)) && Number(deadline) > Date.now(), "Workflow execution deadline exceeded");
}
