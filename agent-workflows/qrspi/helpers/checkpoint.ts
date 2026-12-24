import { assert } from "../../../packages/workflow-runtime/src/validation.ts";

export function assertSpecKitCheckpoint(value: { schemaVersion?: unknown; executionBackend?: unknown }) {
  assert(value.schemaVersion === 2 && value.executionBackend === "spec-kit", "Unsupported checkpoint: only Spec Kit workspace processes can resume; historical executions require explicit migration");
}
