import { open, readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { assert } from "./validation.ts";
import { validateRetryState, type RetryState } from "./inference-retry.ts";

/** Local single-owner state, retained with the native directory by checkpoints.
 * This does not provide shared provider admission or authorize cross-run replay. */
export function retryStateFile(dir: string, scope: string) {
  assert(/^[a-f0-9]{64}$/.test(scope), "Missing trusted inference scope");

  return join(dir, `inference-retry-state-${scope}.json`);
}

export async function readRetryState(dir: string, scope: string): Promise<RetryState | undefined> {
  const file = retryStateFile(dir, scope);

  try {
    assert((await stat(file)).size <= 4096, "Inference recovery state exceeds bound");
    const value = JSON.parse(await readFile(file, "utf8"));

    assert(value.scope === scope && Object.keys(value).sort().join() === "scope,state", "Inference recovery scope mismatch");

    return validateRetryState(value.state);
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return;

    throw error; }
}

export async function writeRetryState(dir: string, scope: string, state: RetryState) {
  validateRetryState(state);
  const previous = await readRetryState(dir, scope);

  assert(!previous || state.observedAt >= previous.observedAt, "Inference recovery clock moved backward");
  const file = retryStateFile(dir, scope), temporary = `${file}.${randomUUID()}.tmp`;
  const text = JSON.stringify({ scope, state });

  assert(Buffer.byteLength(text) <= 4096, "Inference recovery state exceeds bound");

  try {
    const handle = await open(temporary, "wx", 0o600);

    try { await handle.writeFile(text); await handle.sync(); } finally { await handle.close(); }

    await rename(temporary, file);
    const directory = await open(dir, "r");

    try { await directory.sync(); } finally { await directory.close(); }

    assert(JSON.stringify(await readRetryState(dir, scope)) === JSON.stringify(state), "Inference recovery readback failed");
  } finally { await rm(temporary, { force: true }); }
}
