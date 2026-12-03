import { createHash } from "node:crypto";
import { assert } from "./core.ts";
import { jsonOutput } from "./pi.ts";
import type { SessionIdentity } from "./session.ts";

export const resultDigest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export type InvocationIdentity = {
  session: SessionIdentity;
  invocationId: string;
  attempt: number;
  nativeSessionId: string;
  nativeSessionFile: string;
  inputVectorDigest: string;
  outputCandidate: string;
  /** Hash of trusted original model/provider/system/schema/resource configuration. */
  contextDigest: string;
};
export type PrimaryResult<T = unknown> = Readonly<{
  schemaVersion: 1;
  identity: InvocationIdentity;
  boundary: { entryId: string; responseDigest: string };
  result: T;
  digest: string;
}>;
function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze); Object.freeze(value);
  }
  return value;
}
export function sealPrimary<T>(identity: InvocationIdentity, entryId: string, text: string,
  validate: (value: unknown) => T): PrimaryResult<T> {
  assert(identity.invocationId.length > 0 && Number.isSafeInteger(identity.attempt) && identity.attempt >= 0 &&
    identity.session.id.length > 0 && identity.session.executionId.length > 0 && identity.session.role.length > 0 &&
    identity.nativeSessionId.length > 0 && identity.nativeSessionFile.startsWith("/") && entryId.length > 0 &&
    /^[a-f0-9]{64}$/.test(identity.inputVectorDigest) && /^[a-f0-9]{64}$/.test(identity.contextDigest) &&
    /^[a-f0-9]{40}$/.test(identity.outputCandidate), "Incomplete primary result provenance");
  const body = structuredClone({ schemaVersion: 1 as const, identity,
    boundary: { entryId, responseDigest: resultDigest(text) }, result: validate(jsonOutput(text, true, true)) });
  return freeze({ ...body, digest: resultDigest(body) });
}
export function assertPrimary(primary: PrimaryResult, identity: InvocationIdentity) {
  const { digest, ...body } = primary;
  assert(digest === resultDigest(body) && resultDigest(identity) === resultDigest(primary.identity), "Stale or mutated primary result identity");
}

/** Resolve only the explicit original entry. Never read the last message after a continuation. */
export function primaryEntry(lines: string[], entryId: string) {
  const rows = lines.map(line => JSON.parse(line)).filter(row => row.id === entryId);
  assert(rows.length === 1 && rows[0].type === "message" && rows[0].message?.role === "assistant" &&
    rows[0].message.stopReason === "stop", "Primary boundary missing, duplicate or unsettled");
  const content = rows[0].message.content;
  assert(Array.isArray(content) && !content.some((part: any) => part.type === "toolCall"), "Primary boundary contains tool calls");
  return content.filter((part: any) => part.type === "text").map((part: any) => part.text).join("");
}
