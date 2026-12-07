import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile, stat, rm } from "node:fs/promises";
import { join } from "node:path";
import { assert } from "./core.ts";
import { digest } from "./storage.ts";
import { localGit, type Member } from "./workspace.ts";

export type CandidateIdentity = {
  repository: string; base: string; candidate: string; executionId: string;
  sourceVector: Member[];
};
/** Private, self-contained Git closure; never a Documents/Actions payload.
 * Full ancestry is intentional: no network/base reconstruction is needed. */
export type CandidateClosure = CandidateIdentity & {
  schemaVersion: 1; format: "git-bundle-v2"; sha256: string; bundleBase64: string;
};
function validate(value: CandidateClosure) {
  assert(value.schemaVersion === 1 && value.format === "git-bundle-v2" &&
    /^[\w.-]+\/[\w.-]+$/.test(value.repository) && /^[a-f0-9]{40}$/.test(value.base) &&
    /^[a-f0-9]{40}$/.test(value.candidate) && value.executionId.length > 0, "Invalid retained candidate identity");
  const bytes = Buffer.from(value.bundleBase64, "base64");
  assert(bytes.length <= 8_000_000 && bytes.toString("base64") === value.bundleBase64 &&
    createHash("sha256").update(bytes).digest("hex") === value.sha256, "Candidate closure digest/bound mismatch");
  assert(value.sourceVector.some(member => member.repository === value.repository && member.commit === value.base), "Candidate source vector/base mismatch");
  return bytes;
}
export async function retainCandidate(directory: string, scratch: string, identity: CandidateIdentity,
  save: (key: string, value: unknown) => Promise<unknown>, read: (key: string) => Promise<unknown>,
  key: string, signal?: AbortSignal): Promise<{ reference: string; digest: string; closure: CandidateClosure }> {
  signal?.throwIfAborted();
  const temporary = await mkdtemp(join(scratch, "retain-"));
  try {
    localGit(directory, ["merge-base", "--is-ancestor", identity.base, identity.candidate]);
    const bundle = join(temporary, "candidate.bundle");
    // HEAD must be the frozen candidate, not a mutable branch selected later.
    assert(localGit(directory, ["rev-parse", "HEAD"]) === identity.candidate, "Candidate moved before retention");
    localGit(directory, ["bundle", "create", "--version=2", bundle, "HEAD"]);
    assert((await stat(bundle)).size <= 8_000_000, "Candidate bundle exceeds bound");
    const bytes = await readFile(bundle);
    const closure: CandidateClosure = { ...identity, schemaVersion: 1, format: "git-bundle-v2",
      sha256: createHash("sha256").update(bytes).digest("hex"), bundleBase64: bytes.toString("base64") };
    validate(closure); signal?.throwIfAborted();
    await save(key, closure);
    const retained = await read(key);
    assert(retained && digest(retained) === digest(closure), "Candidate retention readback mismatch");
    signal?.throwIfAborted();
    return { reference: key, digest: digest(closure), closure };
  } finally { await rm(temporary, { recursive: true, force: true }); }
}
/** Caller supplies an empty isolated repository and private scratch directory. */
export async function materializeCandidate(value: CandidateClosure, directory: string, scratch: string) {
  const bytes = validate(value), temporary = await mkdtemp(join(scratch, "restore-"));
  try {
    const bundle = join(temporary, "candidate.bundle"); await writeFile(bundle, bytes, { mode: 0o600 });
    localGit(directory, ["bundle", "verify", bundle]);
    localGit(directory, ["fetch", "--quiet", bundle, "HEAD"]);
    assert(localGit(directory, ["rev-parse", "FETCH_HEAD"]) === value.candidate, "Retained commit mismatch");
    localGit(directory, ["merge-base", "--is-ancestor", value.base, value.candidate]);
    localGit(directory, ["checkout", "--quiet", "--detach", value.candidate]);
    return value.candidate;
  } finally { await rm(temporary, { recursive: true, force: true }); }
}

/** Read-only reconciliation. Absence is NOT evidence that another push is safe. */
export async function observeCandidatePublication(github: { git: (directory: string, args: string[], repository: string, write?: boolean, signal?: AbortSignal) => Promise<string> },
  directory: string, intent: { repository: string; branch: string; candidate: string }, signal?: AbortSignal) {
  assert(/^[\w.-]+\/[\w.-]+$/.test(intent.repository) && /^agentic\/[\w/-]+$/.test(intent.branch) && /^[a-f0-9]{40}$/.test(intent.candidate), "Invalid publication intent");
  try {
    const remote = await github.git(directory, ["ls-remote", `https://github.com/${intent.repository}.git`, `refs/heads/${intent.branch}`], intent.repository, false, signal);
    const commit = remote.split(/\s/)[0];
    return { status: commit === intent.candidate ? "verified" : commit ? "conflict" : "uncertain" } as const;
  } catch { signal?.throwIfAborted(); return { status: "uncertain" } as const; }
}
