/** Enforcement only. The selected Spec Kit workflow schedules all phases. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFileSync, appendFileSync } from "node:fs";
import { assert } from "./core.ts";

type Policy = { phase: "interview" | "reformat"; nativeSessionId: string; nativeSessionFile: string;
  api: "openai-completions"; maxOutputTokens: number; auditFile: string };
export default function phaseExtension(pi: ExtensionAPI) {
  const path = process.env.WORKFLOW_SESSION_PHASE;
  if (!path) return;
  const policy: Policy = JSON.parse(readFileSync(path, "utf8"));
  assert(["interview", "reformat"].includes(policy.phase) && policy.api === "openai-completions" &&
    Number.isSafeInteger(policy.maxOutputTokens) && policy.maxOutputTokens > 0 && policy.nativeSessionFile.startsWith("/"), "Invalid host phase policy");
  let forbidden = false;
  pi.on("session_start", (_event, ctx) => {
    if (ctx.sessionManager.getSessionId() !== policy.nativeSessionId || ctx.sessionManager.getSessionFile() !== policy.nativeSessionFile) {
      forbidden = true; ctx.abort(); throw Error("Exact original session required");
    }
  });
  // Blocks native, MCP and nested codemode execution without unregistering schemas.
  pi.on("tool_call", (event, ctx) => {
    forbidden = true;
    appendFileSync(policy.auditFile, JSON.stringify({ phase: policy.phase, status: "forbidden-tool", tool: event.toolName }) + "\n", { mode: 0o600 });
    ctx.abort();
    return { block: true, reason: "Execution denied during selected host phase" };
  });
  pi.on("before_provider_request", (event, ctx) => {
    if (forbidden) { ctx.abort(); throw Error("Forbidden phase call; no retry"); }
    // Only the explicitly supported OpenAI-completions serialization. Keep tools,
    // system and history untouched. This is NOT a cross-provider control claim.
    const payload = event.payload as Record<string, unknown>;
    return { ...payload, tool_choice: "none", max_tokens: policy.maxOutputTokens };
  });
}
