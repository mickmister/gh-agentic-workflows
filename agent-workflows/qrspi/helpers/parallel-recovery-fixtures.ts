/** Independent fault boundaries, not a scheduler or a service implementation. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { localGit } from "../../../packages/workflow-runtime/src/workspace-files.ts";
import { PublicationCommandError } from "../../../packages/workflow-runtime/src/publication-command.ts";

export const caseIds = ["PR-01", "PR-02", "PR-03", "PR-04", "PR-05", "PR-06", "PR-07", "PR-08",
  "PR-09", "PR-10", "PR-11", "PR-12", "PR-13", "PR-14", "PR-15", "PR-16", "PR-17", "PR-18"] as const;
export type CaseId = typeof caseIds[number];
export type Receipt = { key: string; sha256: string; bytes: number };

/** Immutable local storage with explicit failure before write or after persistence.
 * The latter must be reconciled by readback, never treated as permission to replay. */
export class FaultStorage {
  readonly receipts = new Map<string, Receipt>();
  writes = 0;
  fault: "none" | "before-write" | "after-write" = "none";
  readonly directory: string;
  constructor(directory: string) { this.directory = directory; }
  async put(key: string, value: Buffer): Promise<Receipt> {
    assert.match(key, /^[a-z0-9-]+$/);

    if (this.fault === "before-write") throw Error("Injected retention failure");

    const receipt = { key, sha256: createHash("sha256").update(value).digest("hex"), bytes: value.length };
    const prior = this.receipts.get(key);

    if (prior) { assert.deepEqual(receipt, prior, "Immutable retention conflict");

      return prior; }

    await writeFile(join(this.directory, key), value, { flag: "wx", mode: 0o600 });
    this.receipts.set(key, receipt); this.writes++;

    if (this.fault === "after-write") throw Error("Injected retention acknowledgement loss");

    return receipt;
  }
  async read(receipt: Receipt) {
    const value = await readFile(join(this.directory, receipt.key));

    assert.equal(createHash("sha256").update(value).digest("hex"), receipt.sha256);
    assert.equal(value.length, receipt.bytes);

    return value;
  }
}

/** All Git effects are in disposable repositories below private HOME. No credentials,
 * App configuration, production repository commits, network, or native model work. */
export async function gitFaultFixture() {
  const root = await mkdtemp(join(homedir(), "parallel-recovery-"));
  const repo = join(root, "repo"), remote = join(root, "remote.git"), storageDirectory = join(root, "storage");

  try {
    await mkdir(repo); await mkdir(remote); await mkdir(storageDirectory);
    localGit(repo, ["init", "-q", "-b", "main"]); localGit(remote, ["init", "-q", "--bare"]);
    localGit(repo, ["config", "user.name", "Independent fixture"]);
    localGit(repo, ["config", "user.email", "fixture@example.invalid"]);
    await writeFile(join(repo, "source.txt"), "base\n"); localGit(repo, ["add", "."]); localGit(repo, ["commit", "-qm", "base"]);
    const base = localGit(repo, ["rev-parse", "HEAD"]);

    await writeFile(join(repo, "source.txt"), "candidate\n"); localGit(repo, ["add", "."]); localGit(repo, ["commit", "-qm", "candidate"]);
    const candidate = localGit(repo, ["rev-parse", "HEAD"]), tree = localGit(repo, ["rev-parse", "HEAD^{tree}"]);
    const bundle = join(root, "candidate.bundle");

    localGit(repo, ["bundle", "create", bundle, "main"]);
    const storage = new FaultStorage(storageDirectory);
    let pushAttempts = 0;

    return {
      root, repo, remote, base, candidate, tree, storage,
      get pushAttempts() { return pushAttempts; },
      retain: async () => storage.put("candidate-bundle", await readFile(bundle)),
      async restore(receipt: Receipt) {
        const retained = join(root, "retained.bundle"), fresh = join(root, "fresh");

        await writeFile(retained, await storage.read(receipt));
        // A genuinely separate process with no access to the original repository's objects.
        execFileSync("git", ["clone", "--quiet", "--branch", "main", retained, fresh], { timeout: 10000 });
        assert.equal(localGit(fresh, ["rev-parse", "HEAD"]), candidate);
        assert.equal(localGit(fresh, ["rev-parse", "HEAD^{tree}"]), tree);

        return fresh;
      },
      push(lostAck = false) {
        pushAttempts++;
        localGit(repo, ["push", "--quiet", remote, `${candidate}:refs/heads/candidate`]);

        if (lostAck) throw Error("Injected push acknowledgement loss");
      },
      remoteHead() { return localGit(repo, ["ls-remote", remote, "refs/heads/candidate"]).split(/\s/)[0]; },
      async rejectPush() {
        await writeFile(join(remote, "hooks/pre-receive"), "#!/bin/sh\necho 'protected ref: Bearer fixture-secret https://user:password@example.invalid' >&2\nexit 1\n", { mode: 0o700 });
        pushAttempts++;

        try { execFileSync("git", ["-C", repo, "push", remote, `${candidate}:refs/heads/candidate`], { encoding: "utf8", stdio: "pipe", timeout: 10000 }); }
        catch (error) {
          const e = error as { status: number; stdout: string; stderr: string };
          const diagnostic = new PublicationCommandError(e.status, null, e.stdout, e.stderr).diagnostic;
          const receipt = await storage.put("rejection", Buffer.from(JSON.stringify(diagnostic)));

          return { receipt, diagnostic };
        }

        throw Error("Rejecting hook unexpectedly accepted push");
      },
      close: () => rm(root, { recursive: true, force: true }),
    };
  } catch (error) { await rm(root, { recursive: true, force: true });

    throw error; }
}

export type QualificationContext = {
  runtime: string; definition: string; sourceBase: string;
  acceptedA: string; acceptedB: string; candidate: string; tree: string; parents: string[];
  repository: string; // explicitly supplied local integrated checkout, inspected read-only
  reviews: { role: "reviewer-1" | "reviewer-2"; candidate: string; tree: string; receipt: string }[];
  verification: { candidate: string; tree: string; commands: string[][]; exitCodes: number[]; receipt: string };
};
export type Observation = {
  candidate: string;
  receipts: { kind: string; reference: string }[]; // real private evidence references, not fabricated fixture IDs
  facts: Record<string, unknown>;
};
/** Adapter must drive the actual integrated services through TWO independent clients
 * where required. No in-memory replacement service is supplied by this harness. */
export type QualificationTarget = {
  runCase(id: CaseId, context: QualificationContext): Promise<Observation>;
  close(): Promise<void>;
};
export type QualificationRow = { id: CaseId; status: "QUALIFIED" | "NOT QUALIFIED"; reason: string; receipts: Observation["receipts"] };

// Facts are observations from retained state/effects, not return-value/job-color assertions.
export const requiredFacts: Record<CaseId, Record<string, unknown>> = {
  "PR-01": { retainedBeforePush: true, readbackMatches: true, pushes: 1 },
  "PR-02": { freshProcess: true, commitMatches: true, treeMatches: true, implementations: 0 },
  "PR-03": { retentionFailed: true, pushes: 0, implementations: 0, publications: 0 },
  "PR-04": { rejected: true, redacted: true, detailsRetained: true, pushes: 1 },
  "PR-05": { acknowledgementLost: true, remoteMatches: true, reconciled: true, pushes: 1,
    implementationsBeforeReconcile: 1, implementationsAfterReconcile: 1,
    publicationsBeforeReconcile: 1, publicationsAfterReconcile: 1, originalResultIdentityUnchanged: true },
  "PR-06": { conflict: true, refUnchanged: true, forcedPushes: 0, publications: 0 },
  "PR-07": { clients: 2, sameReceipt: true, implementations: 1, publications: 1 },
  "PR-08": { sameKeyChangedPayloadRejected: true, changedKeySameIntentRejected: true,
    originalReceiptUnchanged: true, originalResultIdentityUnchanged: true, originalStateUnchanged: true,
    effectsBeforeConflicts: 1, effectsAfterPayloadConflict: 1, effectsAfterKeyConflict: 1, extraEffects: 0 },
  "PR-09": { launchAcknowledgementLost: true, reconciled: true, launches: 1, implementations: 1 },
  "PR-10": { staleOwnerRejected: true, cancelDurable: true, staleEffects: 0 },
  "PR-11": { interruptedDelivery: true, cancelDurable: true, deliveryReconciled: true, activeHelpers: 0, launches: 1 },
  "PR-12": { observationTimedOut: true, cancellations: 0, sameHandle: true, resultEventuallyReadable: true, launches: 1 },
  "PR-13": { wrongActorRejected: true, wrongWorkspaceRejected: true, leakedEvidence: 0, extraEffects: 0 },
  "PR-14": { receiptParity: true, resultParity: true, evidenceParity: true, sharedAuthority: true },
  "PR-15": { pathReasonReturned: true, sameKeyRepair: true, sameAuthorizedInvocation: true,
    resultIdentityUnchanged: true, invalidDeclarationReceipts: 0, sealsBeforeInvalid: 0, sealsAfterInvalid: 0,
    effectsBeforeInvalid: 0, effectsAfterInvalid: 0, authorityRemainsOpenAfterInvalid: true,
    sealedAfterCorrection: true, sealsAfterCorrection: 1, successfulResultReceipts: 1, effectsAfterSeal: 0 },
  "PR-16": { oldResultUnchanged: true, oldAuthorityRejected: true, uncertainAuthorityRejected: true, freshAuthorization: true, newResultIdentity: true, historyPreserved: true, freshReviewsAndTest: true },
  "PR-17": { exactMergeParents: true, exactTreeReviewed: true, requiredChecksPassed: true, landingReadbackMatches: true },
  "PR-18": { authorizedWitness: true, sourceLandingVerified: true, nativeEvidenceInspected: true, effectEvidenceInspected: true, noHistoricalReplay: true },
};
export const requiredReceipts: Record<CaseId, string[]> = {
  "PR-01": ["retention", "push"], "PR-02": ["retention", "restore"], "PR-03": ["retention-failure", "effects"],
  "PR-04": ["git-diagnostic", "effects"], "PR-05": ["push-intent", "before-reconciliation", "reconciliation", "after-reconciliation", "effects"], "PR-06": ["conflict", "effects"],
  "PR-07": ["client-1", "client-2", "effects"], "PR-08": ["original", "same-key-payload-conflict", "changed-key-intent-conflict", "state-after-payload-conflict", "state-after-key-conflict", "effects"],
  "PR-09": ["launch-intent", "reconciliation", "effects"], "PR-10": ["ownership", "cancel", "effects"],
  "PR-11": ["cancel-intent", "delivery-reconciliation", "effects"], "PR-12": ["timeout", "result", "effects"],
  "PR-13": ["denials", "effects"], "PR-14": ["cli", "service", "workflow", "private-evidence"],
  "PR-15": ["before-invalid-declaration", "path-rejection", "after-invalid-declaration", "sealed-result", "after-correction", "effects"], "PR-16": ["old-result", "authorization", "new-result", "reviews", "test"],
  "PR-17": ["parents", "reviews", "test", "landing"], "PR-18": ["authorization", "workflow", "landing", "native", "effects"],
};

export function inspectObservation(id: CaseId, context: QualificationContext, observation: Observation) {
  assert.equal(observation.candidate, context.candidate, "Evidence must bind the exact candidate");
  for (const [key, expected] of Object.entries(requiredFacts[id])) assert.deepEqual(observation.facts[key], expected, `${id}: ${key}`);
  for (const kind of requiredReceipts[id]) assert(observation.receipts.some(r => r.kind === kind && r.reference.trim()), `${id}: missing ${kind} receipt`);
}

export function inspectContext(context: QualificationContext) {
  for (const pin of [context.runtime, context.definition, context.sourceBase, context.acceptedA, context.acceptedB, context.candidate, context.tree, ...context.parents]) assert.match(pin, /^[a-f0-9]{40}$/);
  assert(context.parents.length >= 2, "Final integration needs actual merge parents");
  assert.equal(localGit(context.repository, ["rev-parse", "HEAD"]), context.candidate, "Target checkout HEAD must be the exact candidate");
  assert.equal(localGit(context.repository, ["status", "--porcelain", "--untracked-files=normal"]), "", "Target checkout must be clean (including nonignored untracked source)");
  assert.equal(localGit(context.repository, ["rev-parse", `${context.candidate}^{tree}`]), context.tree);
  assert.deepEqual(localGit(context.repository, ["show", "-s", "--format=%P", context.candidate]).split(" "), context.parents);
  for (const pin of [context.sourceBase, context.acceptedA, context.acceptedB]) localGit(context.repository, ["merge-base", "--is-ancestor", pin, context.candidate]);
  for (const role of ["reviewer-1", "reviewer-2"]) assert(context.reviews.some(r => r.role === role && r.candidate === context.candidate && r.tree === context.tree && r.receipt.trim()), `Missing exact-result ${role}`);
  const v = context.verification;

  assert.equal(v.candidate, context.candidate); assert.equal(v.tree, context.tree); assert(v.receipt.trim());
  assert(v.commands.length > 0 && v.commands.every(c => c.length > 0 && c.every(a => typeof a === "string" && a.length > 0)));
  assert.equal(v.commands.length, v.exitCodes.length); assert(v.exitCodes.every(code => code === 0), "Required checks cannot be rejected/skipped");
}

/** Final-mode entrypoint must execute the harness from the validated checkout,
 * not label observations from a different checkout with the candidate's identity.
 * This runs before importing/constructing the separately reviewed target adapter. */
export function inspectExecutionContext(context: QualificationContext) {
  inspectContext(context);
  assert.equal(realpathSync(process.cwd()), realpathSync(context.repository),
    "Final execution cwd must be the candidate's hosted source directory");
  assert.equal(realpathSync(fileURLToPath(import.meta.url)),
    realpathSync(join(context.repository, "agent-workflows/qrspi/helpers/parallel-recovery-fixtures.ts")),
    "Final harness must be loaded from the exact candidate checkout");
}

export async function qualify(context?: QualificationContext, target?: QualificationTarget): Promise<QualificationRow[]> {
  const rows: QualificationRow[] = [];

  try {
    if (!context || !target) return caseIds.map(id => ({ id, status: "NOT QUALIFIED", reason: "Accepted integrated A/B context and actual target adapter not supplied", receipts: [] }));

    inspectContext(context);

    for (const id of caseIds) {
      let receipts: Observation["receipts"] = [];

      try {
        const observation = await target.runCase(id, context);

        receipts = observation.receipts;
        inspectObservation(id, context, observation);
        rows.push({ id, status: "QUALIFIED", reason: "Target observations satisfy case contract; inspect referenced private evidence independently", receipts });
      } catch (error) {
        rows.push({ id, status: "NOT QUALIFIED", reason: error instanceof Error ? error.message : "Target observation failed", receipts });
        // Do not blindly run more effects after an uncertain failure. Fresh authority is required.
        for (const remaining of caseIds.slice(caseIds.indexOf(id) + 1)) rows.push({ id: remaining, status: "NOT QUALIFIED", reason: `Not executed after ${id} failure`, receipts: [] });
        break;
      }
    }

    return rows;
  } finally { await target?.close(); }
}
