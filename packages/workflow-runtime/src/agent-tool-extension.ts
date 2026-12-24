import { readFile } from 'node:fs/promises';
import { workerCatalog, workspaceSchema, type WorkerTool } from './worker-operations.ts';
import { request } from "node:http";
import { Type } from "typebox";
import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default async function(pi: ExtensionAPI) {
  const tools: WorkerTool[] = JSON.parse(await readFile(process.env.WORKFLOW_WORKER_TOOLS!, 'utf8'));

  registerAgentTools(pi, tools);
}

/** Trusted host selection must match the authenticated bridge's implemented tools. */
export function registerAgentTools(pi: ExtensionAPI, names: readonly ("workspace_operation" | "agent_result_submit")[] | WorkerTool[]) {
  const defaults = workerCatalog([]);
  const tools = names.map(item => typeof item === 'string' ? defaults.find(tool => tool.name === item) ?? { name: item, description: 'Compatibility adapter; call {area:"help"} to inspect effective operations. No delegation.', parameters: workspaceSchema(defaults) } : item);

  for (const { name, description, parameters } of tools) pi.registerTool(defineTool({ name, label: name, executionMode: "sequential",
    description, parameters: Type.Unsafe(parameters),
    async execute(callId, args, signal) {
      const value = await new Promise<string>((ok, fail) => {
        const req = request({ socketPath: process.env.WORKFLOW_TOOL_SOCKET, path: "/tool", method: "POST", signal,
          headers: { authorization: `Bearer ${process.env.WORKFLOW_TOOL_TOKEN}`, "content-type": "application/json" } }, res => {
          const parts: Buffer[] = []; let size = 0;

          res.on("data", part => { size += part.length; parts.push(part); });
          res.on("end", () => ok(Buffer.concat(parts).toString("utf8"))); res.on("error", fail);
        });

        req.on("error", fail); req.end(JSON.stringify({ name, args, callId }));
      });
      const parsed = JSON.parse(value);

      return { content: [{ type: "text" as const, text: value }], details: { failed: Boolean(parsed.error) }, isError: Boolean(parsed.error) };
    },
  }));
}
