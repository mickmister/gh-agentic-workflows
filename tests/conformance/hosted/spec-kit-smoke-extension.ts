import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { registerAgentTools } from '../../../packages/workflow-runtime/src/agent-tool-extension.ts';

// This host uses its historical final-JSON contract, not invocation seal storage.
// Do not advertise agent_result_submit when the bridge cannot implement it.
export default function(pi: ExtensionAPI) {
  registerAgentTools(pi, ['workspace_operation']);
}
