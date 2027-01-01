import { assert } from "./validation.ts";
import { digest, type PrivateStore } from "./storage.ts";

/** Native/engine evidence is create-only except an explicit same-invocation
 * success -> failure correction after a late settlement failure. This uses the
 * store's existing best-effort preflight/readback, not atomic CAS or replay. */
export async function saveTerminalEvidence(store: Pick<PrivateStore, "read" | "put">, key: string, value: any, kind: "session" | "state") {
  const current = await store.read(key);

  if (!current) return store.put(key, value, { create: true });

  const before: any = current.value, old = before?.[kind], next = value?.[kind];

  assert(old && next && (kind === "session" ? old.status === "completed" && next.status === "failed" : ["accepted", "exhausted"].includes(old.status) && next.status === "uncertain") &&
    typeof old.executionId === "string" && old.executionId === next.executionId &&
    (kind === "session" ? old.id === next.id && old.role === next.role && old.sourceSha === next.sourceSha : digest(old.binding) === digest(next.binding)),
  "Terminal evidence correction requires the same successful invocation and a failed replacement");

  return store.put(key, { ...value, supersedesTerminalDigest: digest(before) }, { etag: current.etag });
}
