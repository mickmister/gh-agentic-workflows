import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { assert } from "./validation.ts";
import { executeHosted, type HostedWorkflow } from "./workflow-binding.ts";

export function bindWorkspace(prepared: HostedWorkflow, seed: { workspace: string; workspace_ref: string }) {
  assert(prepared.request.workspace.handle === seed.workspace && prepared.request.workspace.ref === seed.workspace_ref, "Workflow workspace binding mismatch");
}

export async function executePrepared(prepared: HostedWorkflow, home: string) {
  await mkdir(join(home, "workflow"), { recursive: true, mode: 0o700 });

  return executeHosted(prepared);
}
