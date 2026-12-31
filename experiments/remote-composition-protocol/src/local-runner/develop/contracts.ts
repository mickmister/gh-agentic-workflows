import { isAbsolute } from 'node:path';
import { z } from 'zod';

const text = z.string().min(1);
const sha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, 'Expected full commit SHA');
const absolute = text.refine(isAbsolute, 'Workspace must be absolute');

export const inputSchema = z.strictObject({ runId: text, workspace: absolute, task: text });
export const workSchema = z.strictObject({ runId: text, cwd: absolute, repo: text, base: sha });
export const changesSchema = z.strictObject({ taskId: text, changes: z.array(z.strictObject({
  repo: text, base: sha, commits: z.array(sha).min(1),
})).length(1) });
export const candidateSchema = z.strictObject({ work: workSchema, changes: changesSchema, commit: sha });
export const checkSchema = z.strictObject({ ok: z.boolean(), commit: sha, summary: z.string() });
export const reviewSchema = z.strictObject({ decision: z.enum(['approve', 'revise']), commit: sha, feedback: z.string() });
export const integratedSchema = z.strictObject({ commit: sha });
export type DevelopInput = z.infer<typeof inputSchema>;
export type Work = z.infer<typeof workSchema>;
export type Changes = z.infer<typeof changesSchema>;
export type Candidate = z.infer<typeof candidateSchema>;
export type Check = z.infer<typeof checkSchema>;
export type Review = z.infer<typeof reviewSchema>;
export type Role = 'implementer' | 'reviewer';

/** Trusted worker owns stable, distinct role sessions and handles across all turns.
 * Results contain JSON only; AbortSignal never enters the workflow journal.
 */
export interface DevelopPorts {
  workspace: {
    prepare(input: DevelopInput): Promise<Work>;
    candidate(work: Work, changes: Changes): Promise<Candidate>;
    check(candidate: Candidate): Promise<Check>;
    integrate(candidate: Candidate, check: Check, review: Review): Promise<{ commit: string }>;
  };
  agents: {
    implement(input: { work: Work; task: string; round: number; feedback: string }, signal: AbortSignal): Promise<Changes>;
    review(input: { candidate: Candidate; check: Check; task: string; round: number }, signal: AbortSignal): Promise<Review>;
    interview(input: { runId: string; role: Role; cwd: string }, signal: AbortSignal): Promise<string>;
  };
}

export function assertChanges(work: Work, changes: Changes, previous?: Changes): void {
  const change = changes.changes[0];
  const prefix = previous?.changes[0].commits ?? [];

  if (changes.taskId !== work.runId || change.repo !== work.repo || change.base !== work.base ||
      change.commits.includes(work.base) || new Set(change.commits).size !== change.commits.length ||
      prefix.some((commit, index) => change.commits[index] !== commit)) throw Error('Unexpected task changes or lost repair series');
}

export function assertWork(expected: Work, actual: Work): void {
  if (expected.runId !== actual.runId || expected.cwd !== actual.cwd || expected.repo !== actual.repo || expected.base !== actual.base) throw Error('Candidate work mismatch');
}
