import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { digest, equal, source, taskRef, type ExecutionScope, type QualifiedResult, type Unit } from './contracts.js';
import { Invocations, type InvocationReceipt } from './invocations.js';

const exec = promisify(execFile);

export const candidateSchema = z.strictObject({ commit: z.string().regex(/^[a-f0-9]{40}$/), tasks: z.array(taskRef), summary: z.string().min(1) });
export const reviewSchema = z.strictObject({ accepted: z.boolean(), candidate: z.string().min(1), checks: z.string().min(1), tasks: z.array(taskRef), findings: z.array(z.string()) });
export type Candidate = z.infer<typeof candidateSchema>;
export type Review = z.infer<typeof reviewSchema>;
export type CheckEvidence = { id: string; candidate: string; commit: string; tree: string; command: string[]; code: number; stdout: string; stderr: string };
/** Host-generated Git/check receipts. No agent-supplied `passed` flag is authoritative. */
export class GitEvidence {
  constructor(readonly repository: string, readonly directory: string, readonly command: readonly string[]) {
    if (!command.length) throw Error('pinned check command required');
  }
  private async git(...args: string[]) { return (await exec('git', ['-C', this.repository, ...args], { maxBuffer: 2_000_000 })).stdout.trim(); }
  async assertSource(expected: z.infer<typeof source>) {
    if (expected.repository !== this.repository || await this.git('rev-parse', 'HEAD') !== expected.commit || await this.git('rev-parse', 'HEAD^{tree}') !== expected.tree) throw Error('stale source vector');

    if (await this.git('status', '--porcelain')) throw Error('dirty source vector');
  }
  private async retain(value: unknown): Promise<string> {
    await mkdir(this.directory, { recursive: true }); const id = digest(value);

    await writeFile(join(this.directory, id + '.json'), JSON.stringify(value, null, 2), { flag: 'wx' }).catch(async e => {
      if (e.code !== 'EEXIST' || !equal(JSON.parse(await readFile(join(this.directory, id + '.json'), 'utf8')), value)) throw e;
    });

    return id;
  }
  async candidate(unit: Unit, candidate: Candidate, invocation: string, scope: ExecutionScope, round: number) {
    await this.assertSource(unit.input.source);

    if (!equal(candidate.tasks, unit.tasks)) throw Error('candidate task coverage mismatch');

    await this.git('merge-base', '--is-ancestor', unit.input.source.commit, candidate.commit);
    const tree = await this.git('rev-parse', candidate.commit + '^{tree}');

    return { id: await this.retain({ kind: 'candidate', scope, round, invocation, unit: unit.id, source: unit.input.source, candidate, tree }), tree };
  }
  async checks(candidate: string, commit: string): Promise<CheckEvidence> {
    await mkdir(this.directory, { recursive: true });
    const worktree = join(this.directory, 'check-' + candidate);
    let code = 0, stdout = '', stderr = '';

    await this.git('worktree', 'add', '--detach', worktree, commit);

    try {
      try { const r = await exec(this.command[0], [...this.command.slice(1)], { cwd: worktree, timeout: 30_000, maxBuffer: 2_000_000 });

        stdout = r.stdout; stderr = r.stderr; }
      catch (e: any) { if (typeof e.code !== 'number') throw e;

        code = e.code; stdout = e.stdout; stderr = e.stderr; }

      const tree = (await exec('git', ['-C', worktree, 'rev-parse', 'HEAD^{tree}'])).stdout.trim();

      if ((await exec('git', ['-C', worktree, 'status', '--porcelain'])).stdout.trim()) throw Error('checks mutated source');

      const record = { candidate, commit, tree, command: [...this.command], code, stdout, stderr };

      return { id: await this.retain({ kind: 'checks', scope: (await this.read(candidate)).scope, ...record }), ...record };
    } finally { await this.git('worktree', 'remove', worktree); }
  }
  async read(id: string) { if (!/^[a-f0-9]{64}$/.test(id)) throw Error('invalid evidence locator');

    const value = JSON.parse(await readFile(join(this.directory, id + '.json'), 'utf8'));

    if (digest(value) !== id) throw Error('corrupt evidence');

    return value; }
  async review(invocation: InvocationReceipt<Review>, candidate: string, checks: CheckEvidence) {
    return this.retain({ kind: 'review', scope: (await this.read(candidate)).scope, invocation: invocation.invocation, actor: invocation.actor, value: invocation.value, candidate, checks: checks.id });
  }
}
/** Exact candidate, check, reviewer, source and coverage checks before publication. */
export class ResultAuthority {
  constructor(readonly invocations: Invocations, readonly git: GitEvidence) {}
  async qualify(unit: Unit, refs: { candidate: string; checks: string; review: string }, scope: ExecutionScope, round: number): Promise<QualifiedResult> {
    if (!equal(await this.invocations.store.execution(scope.goal, scope.actor, unit), scope) || ![0, 1].includes(round)) throw Error('foreign result execution authority');

    await this.git.assertSource(unit.input.source);
    const c = await this.git.read(refs.candidate), checks = await this.git.read(refs.checks), review = await this.git.read(refs.review);

    if (c.kind !== 'candidate' || c.unit !== unit.id || !equal(c.source, unit.input.source) || !equal(c.candidate.tasks, unit.tasks)) throw Error('stale candidate evidence');

    if (![c, checks, review].every(e => equal(e.scope, scope)) || c.round !== round) throw Error('foreign evidence scope/generation');

    const expected = { key: `${scope.binding}:generation:${scope.generation}:repair:${round}`, workspace: scope.workspace, scope, unit };
    const implement = await this.invocations.verify(c.invocation, 'implementer', c.candidate, expected);

    if (checks.kind !== 'checks' || checks.candidate !== refs.candidate || checks.commit !== c.candidate.commit || checks.tree !== c.tree || checks.code !== 0 || !equal(checks.command, this.git.command)) throw Error('stale/failed checks');

    const reviewed = await this.invocations.verify(review.invocation, 'reviewer', review.value, expected);

    if (implement.value.actor === reviewed.value.actor || review.actor !== reviewed.value.actor) throw Error('reviewer must be independent');

    if (review.kind !== 'review' || !review.value.accepted || review.value.findings.length || review.candidate !== refs.candidate || review.checks !== refs.checks
      || review.value.candidate !== refs.candidate || review.value.checks !== refs.checks || !equal(review.value.tasks, unit.tasks)) throw Error('stale/rejected review');

    return { scope, round, unit: unit.id, tasks: unit.tasks, source: unit.input.source, candidate: refs.candidate, checks: refs.checks, review: refs.review, implementInvocation: c.invocation, reviewInvocation: review.invocation,
      delivery: 'isolated-git-candidate', evidenceDigest: digest({ c, checks, review }) };
  }
}
