import { Ajv } from "ajv";
import { Type, type Static } from "typebox";
import type { WorkerTool } from "../../../packages/workflow-runtime/src/worker-operations.ts";

const path = Type.Union([Type.Literal("plan.md"), Type.Literal("slug.ts"), Type.Literal("slug.test.ts")]);
const empty = Type.Object({}, { additionalProperties: false });
const source = <T extends string, A extends ReturnType<typeof Type.Object>>(operation: T, args: A) =>
  Type.Object({ area: Type.Literal("source"), operation: Type.Literal(operation), args }, { additionalProperties: false });

// Historical fixture protocol: content/write and commit, not production text/write
// or git-commit. Role and state-dependent authority is still checked by SmokeTools.
export const smokeWorkspaceSchema = Type.Union([
  Type.Object({ area: Type.Literal("help") }, { additionalProperties: false }),
  source("read", Type.Object({ path }, { additionalProperties: false })),
  source("write", Type.Object({ path, content: Type.String({ maxLength: 32000 }) }, { additionalProperties: false })),
  Type.Object({ area: Type.Literal("source"), operation: Type.Union([Type.Literal("test"), Type.Literal("status")]), args: Type.Optional(empty) }, { additionalProperties: false }),
  source("commit", Type.Object({ message: Type.String({ minLength: 1, maxLength: 160, pattern: "\\S" }) }, { additionalProperties: false })),
]);
export const smokeWorkspaceTool: WorkerTool = {
  name: "workspace_operation",
  description: "Historical smoke workspace: help, source read/write/test/status/commit. Write uses content. Role and RED/GREEN checks apply; no delegation or result submission. Final response must use the assigned final-JSON contract.",
  parameters: { ...smokeWorkspaceSchema },
};
export const validateSmokeWorkspace = new Ajv({ strict: true }).compile<Static<typeof smokeWorkspaceSchema>>(smokeWorkspaceSchema);
