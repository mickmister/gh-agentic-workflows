import { checkFormSource, formCheck, type CheckCommand } from './remote-source-check.ts';
import { retainedCommand, evidenceWindow } from './retained-command.ts';
import { readFile, writeFile, mkdir, lstat } from 'node:fs/promises';
import { join, resolve, dirname, sep } from 'node:path';
import { z } from 'zod';
import { path as safePath } from '../../workflow-tools/src/contracts.ts';
import { sourceSubmission, submissionIdentity, bundleReview, type SourceSubmission } from '../../workflow-tools/src/source-submission.ts';
import { digest } from '../../workflow-tools/src/admission.ts';
import { DevelopmentMechanics } from './development-mechanics.ts';

export type GitMember = { member: string; repository: string; branch: string; base: string; checkoutTip: string; directory: string; remote: string; check: string[] };
type Delivery = { bundle: string; entries: Landing[]; state: string };
type Landing = { member: string; repository: string; branch: string; base: string; checkoutTip: string; destinationBase: string; candidate: string; integrated: string;
  state: 'known-unsent' | 'attempted' | 'rejected' | 'delivered'; key: string };
/** Remote-only source mechanics. Native Spec Kit owns sequencing; this class
 * only enforces Git capability, exact-vector evidence and publication fences. */
export class GitSubmissionMechanics extends DevelopmentMechanics {
  readonly members: GitMember[];
  bundle?: SourceSubmission;
  submitted?: SourceSubmission;
  readonly bases = new Map<string, string>();
  readonly destinationBases = new Map<string, string>();
  readonly pushMember?: (member: GitMember, tip: string) => Promise<void>;
  private busy = false;
  private integrating = false;
  private conflicts: { member: string; original: string; destination: string; paths: string[] }[] = [];
  constructor(options: ConstructorParameters<typeof DevelopmentMechanics>[0] & { members: GitMember[]; pushMember?: (member: GitMember, tip: string) => Promise<void> }) {
    super(options); this.members = [...options.members].sort((a, b) => a.member.localeCompare(b.member)); this.pushMember = options.pushMember;
  }
  private async bundleGit(member: GitMember, args: string[], network = false, factual = false) {
    const { stdout } = await retainedCommand('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=never', '-C', member.directory, ...args], {
      env: { PATH: process.env.PATH, HOME: this.options.home, LANG: 'C.UTF-8', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
        ...(network ? this.options.networkEnv : {}) }, logs: join(this.options.home, 'command-logs'), signal: factual ? undefined : this.options.signal });

    return ['log', 'show', 'diff'].includes(args[0]) ? stdout : stdout.trim();
  }
  private member(raw: unknown) { const value = this.members.find(member => member.member === raw);

    if (!value) throw Error('Source member denied');

    return value; }
  override async initialize() {
    const retained = (await this.options.authority.records.read(this.options.execution))!.value.receipt.resolved.sources;

    if (retained.length !== this.members.length || !this.members.length
      || new Set(this.members.map(member => member.member)).size !== this.members.length
      || new Set(this.members.map(member => member.repository)).size !== this.members.length) throw Error('Complete unambiguous source vector required');

    for (const member of this.members) {
      if (!retained.some(pin => pin.repo === member.member && pin.repository === member.repository && pin.commit === member.checkoutTip && (pin.base ?? pin.commit) === member.base)
        || await this.bundleGit(member, ['rev-parse', 'HEAD']) !== member.checkoutTip) throw Error('Retained source vector mismatch');

      await this.bundleGit(member, ['merge-base', '--is-ancestor', member.base, member.checkoutTip]);
      await this.clean(member, member.checkoutTip);
      this.bases.set(member.member, member.base);
      this.destinationBases.set(member.member, member.base);
    }

    await this.save();
  }
  private async locked<T>(work: () => Promise<T>) {
    if (this.busy) throw Error('Concurrent source mutation denied');

    this.busy = true;

    try { return await work(); } finally { this.busy = false; }
  }
  private async clean(member: GitMember, tip: string) {
    if (await this.bundleGit(member, ['rev-parse', 'HEAD']) !== tip || await this.bundleGit(member, ['status', '--porcelain', '--untracked-files=all'])) throw Error('Submitted tip/tree changed');
  }
  private async validate(raw: unknown, current = true) {
    const value = sourceSubmission.parse(raw);

    if (value.entries.length !== this.members.length) throw Error('Incomplete submission vector');

    for (const entry of value.entries) {
      const member = this.member(entry.member);

      if (entry.repository !== member.repository || entry.base !== this.bases.get(member.member) || (entry.destinationBase ?? entry.base) !== this.destinationBases.get(member.member)) throw Error('Wrong submission repository/base');

      await this.bundleGit(member, ['merge-base', '--is-ancestor', entry.base, entry.tip]);
      await this.bundleGit(member, ['merge-base', '--is-ancestor', member.checkoutTip, entry.tip]);
      const paths = (await this.bundleGit(member, ['diff', '--name-only', entry.base, entry.tip])).split('\n');

      if (paths.some(path => path === '.gitmodules' || path.startsWith('.github/'))) throw Error('Deployment/control changes denied');

      if (current) await this.clean(member, entry.tip);
    }

    return value;
  }
  private async assertBundle() { if (!this.bundle) throw Error('Implementer must submit Git refs');

    return this.validate(this.bundle); }
  override async worker(policy: string, call: { name: string; args: Record<string, any> }) {
    await this.options.active();

    if (call.name !== 'workspace_operation' || call.args.area !== 'source') throw Error('Source capability denied');

    const operation = String(call.args.operation), args = call.args.args ?? {};

    if (!['implementer', 'reviewer'].includes(policy)) throw Error('Role denied');

    if (operation === 'git-submit') {
      if (policy !== 'implementer') throw Error('Read-only reviewer');

      return this.locked(async () => { const bundle = await this.validate(args);

        this.bundle = structuredClone(bundle);

        if (!this.integrating) this.submitted = structuredClone(bundle);

        this.state.candidate = await submissionIdentity(bundle); this.state.checked = ''; this.state.approved = ''; await this.save();

        return { bundle, identity: this.state.candidate }; });
    }

    const member = this.member(args.member);

    if (operation === 'check-read') {
      if (policy !== 'reviewer') throw Error('Check evidence is reviewer-only');

      const check = await this.currentCheck();
      const entry = this.bundle!.entries.find(entry => entry.member === member.member)!;

      if (!check || args.bundle !== check.bundle || args.repository !== entry.repository || args.candidate !== entry.tip) throw Error('Missing/stale/foreign check evidence');

      const row = check.entries.find(row => row.member === member.member)!;
      const selected = args.command === undefined ? row : row.commands?.find(command => command.id === args.command);

      if (!selected) throw Error('Missing/foreign check command');

      const stdout = evidenceWindow(selected.stdout, args), stderr = evidenceWindow(selected.stderr, args);

      return { bundle: check.bundle, member: row.member, repository: row.repository, candidate: row.candidate, passed: selected.passed,
        commands: row.commands?.map(({ stdout, stderr, ...command }) => ({ ...command, stdoutCharacters: stdout.length, stderrCharacters: stderr.length })),
        stdout: stdout.text, stderr: stderr.text, windows: { stdout, stderr }, retention: 'Complete private logs retained in exact check journal; select command id and offset/length to page streams in characters' };
    }

    if (operation === 'git-history' && policy === 'implementer' && this.integrating) {
      const original = evidenceWindow(await this.bundleGit(member, ['log', '-p', `${member.base}..${this.submitted!.entries.find(entry => entry.member === member.member)!.tip}`]), args);
      const destination = evidenceWindow(await this.bundleGit(member, ['log', '-p', `${member.base}..${this.destinationBases.get(member.member)}`]), args);

      return { original: original.text, destination: destination.text, windows: { original, destination } };
    }

    if (operation === 'git-status') return { member: member.member, base: this.bases.get(member.member), checkoutTip: member.checkoutTip, destinationBase: this.destinationBases.get(member.member), tip: await this.bundleGit(member, ['rev-parse', 'HEAD']), status: await this.bundleGit(member, ['status', '--porcelain']) };

    if (['git-log', 'git-diff', 'git-show'].includes(operation)) {
      const bundle = this.integrating && policy === 'implementer' ? this.bundle! : await this.assertBundle(), entry = bundle.entries.find(entry => entry.member === member.member)!;
      const commits = (await this.bundleGit(member, ['rev-list', `${entry.base}..${entry.tip}`])).split('\n').filter(Boolean);
      const destinationBase = this.destinationBases.get(member.member)!;

      if (operation === 'git-log') {
        const log = await this.bundleGit(member, ['log', '--format=%H %P %s', `${entry.base}..${entry.tip}`]);

        return { bundle: this.state.candidate, member: member.member, log: evidenceWindow(log, args).text, window: evidenceWindow(log, args) };
      }

      if (operation === 'git-show') {
        const commit = z.string().regex(/^[a-f0-9]{40}$/).parse(args.commit);

        if (!commits.includes(commit)) throw Error('Commit outside submission');

        const diff = await this.bundleGit(member, ['show', '-m', '--format=fuller', '--no-ext-diff', '--no-textconv', commit, '--']);

        return { bundle: this.state.candidate, member: member.member, diff: evidenceWindow(diff, args).text, window: evidenceWindow(diff, args) };
      }

      const diff = await this.bundleGit(member, ['diff', '--no-ext-diff', '--no-textconv', entry.base, entry.tip, '--']);
      const integratedDiff = await this.bundleGit(member, ['diff', '--no-ext-diff', '--no-textconv', destinationBase, entry.tip, '--']);

      return { bundle: this.state.candidate, member: member.member, base: entry.base, destinationBase,
        diff: evidenceWindow(diff, args).text, integratedDiff: evidenceWindow(integratedDiff, args).text,
        windows: { diff: evidenceWindow(diff, args), integratedDiff: evidenceWindow(integratedDiff, args) } };
    }

    if (operation === 'git-commit') {
      if (policy !== 'implementer') throw Error('Read-only reviewer');

      return this.locked(async () => {
        const message = z.string().min(1).max(2000).parse(args.message);

        await this.bundleGit(member, ['add', '-A', '--', '.', ':!.github', ':!.gitmodules']);

        if (!await this.bundleGit(member, ['diff', '--cached', '--name-only'])) throw Error('No staged source change');

        await this.bundleGit(member, ['-c', 'user.name=Workflow', '-c', 'user.email=workflow@localhost', 'commit', '-m', message]);

        if (!this.integrating) this.bundle = undefined;

        this.state.checked = ''; this.state.approved = '';

        return { member: member.member, tip: await this.bundleGit(member, ['rev-parse', 'HEAD']) };
      });
    }

    if (!['read', 'write', 'list'].includes(operation) || operation === 'write' && policy !== 'implementer') throw Error('Role policy denied');

    if (operation === 'list') return (await this.bundleGit(member, ['ls-files'])).split('\n');

    const relative = safePath.parse(args.path), target = resolve(member.directory, relative);

    if (!target.startsWith(resolve(member.directory) + sep) || relative.split('/').some(part => part.toLowerCase() === '.git')) throw Error('Git metadata/outside source denied');

    let cursor = member.directory;

    for (const part of relative.split('/')) { cursor = join(cursor, part); const info = await lstat(cursor).catch((e: any) => { if (e.code !== 'ENOENT') throw e;

        return null; });

      if (info?.isSymbolicLink() || info && !info.isDirectory() && !info.isFile()) throw Error('Unsafe source entry'); }

    if (operation === 'read') {
      if (policy === 'reviewer') await this.assertBundle();

      const text = await readFile(target, 'utf8');

      if (policy === 'reviewer') await this.assertBundle();

      return { ...evidenceWindow(text, args), contentDigest: digest(text) };
    }

    if (relative.startsWith('.github/') || relative === '.gitmodules' || typeof args.text !== 'string') throw Error('Source write denied');

    return this.locked(async () => { await mkdir(dirname(target), { recursive: true }); await writeFile(target, args.text);

      if (!this.integrating) this.bundle = undefined;

      this.state.checked = ''; this.state.approved = '';

      return { written: relative, member: member.member }; });
  }
  override async operation(operation: string, args: Record<string, any> = {}): Promise<any> {
    return this.locked(() => this.bundleOperation(operation, args));
  }
  private async bundleOperation(operation: string, args: Record<string, any>): Promise<any> {
    if (operation !== 'delivery-facts') await this.options.active();

    switch (operation) {
      case 'begin': {
        this.state.cycle++; this.state.checked = ''; this.state.approved = ''; await this.save();

        return { generation: `cycle-${this.state.cycle}-integration-${this.state.integration}`, session: this.state.implementer,
          payload: JSON.stringify({ task: (await this.options.authority.records.read(this.options.execution))!.value.receipt.resolved.intent.input.task,
            sources: this.members.map(({ member, repository, checkoutTip }) => ({ member, repository, base: this.bases.get(member), checkoutTip, destinationBase: this.destinationBases.get(member) })), feedback: this.state.feedback, checks: await this.checkDiagnostics() }) };
      }

      case 'integration-input': {
        const sources = this.members.map(({ member, repository, checkoutTip }) => ({ member, repository, base: this.bases.get(member), checkoutTip, destinationBase: this.destinationBases.get(member) }));

        return { generation: `integration-${this.state.integration}-${this.state.reviews}`, session: this.state.implementer,
          payload: JSON.stringify({ task: (await this.options.authority.records.read(this.options.execution))!.value.receipt.resolved.intent.input.task,
            sources, original: this.submitted, integrated: this.bundle, conflicts: this.conflicts, feedback: this.state.feedback,
            checks: (await this.options.authority.records.read(this.options.execution))!.value.receipt.result?.check ?? null,
            correctionRequired: !!this.state.feedback, resolveRequired: this.conflicts.length > 0 }) };
      }

      case 'integration-completed': {
        await this.validateTurn(args.session, 'implement');
        await this.assertBundle();

        for (const member of this.members) {
          await this.bundleGit(member, ['merge-base', '--is-ancestor', this.destinationBases.get(member.member)!, await this.bundleGit(member, ['rev-parse', 'HEAD'])]);

          if (await this.bundleGit(member, ['ls-files', '--unmerged'])) throw Error('Unresolved integration');
        }

        await this.journal(value => ({ ...value, integrations: [...(value.integrations ?? []), { original: this.submitted, conflicts: this.conflicts, resolved: this.bundle, session: args.session }] }));
        this.state.implementer = args.session; this.conflicts = []; this.integrating = false; await this.retainSubmission(); await this.save();

        return {};
      }

      case 'freeze': { const bundle = await this.assertBundle();

        this.state.candidate = await submissionIdentity(bundle); await this.retainSubmission(); await this.save();

        return { bundle: this.state.candidate }; }

      case 'check': {
        const bundle = await this.assertBundle(), identity = await submissionIdentity(bundle), checks: { member: string; repository: string; candidate: string; passed: boolean; stdout: string; stderr: string; commands?: CheckCommand[] }[] = [];

        for (const entry of bundle.entries) {
          const member = this.member(entry.member); let passed = false, stdout = '', stderr = '';
          const commands: CheckCommand[] = [];

          try { const result = member.check.length === 1 && member.check[0] === formCheck
            ? { stdout: JSON.stringify({ passed: 'Frozen dependency preparation, form tests, UI policy, static/build and browser scenarios', captures: await checkFormSource(member.directory, this.options.home, this.options.signal, { bundle: identity, member: entry.member, repository: entry.repository, candidate: entry.tip }, undefined, command => commands.push(command)) }), stderr: '' }
            : await retainedCommand(member.check[0], member.check.slice(1), { cwd: member.directory, env: { PATH: process.env.PATH, HOME: this.options.home, LANG: 'C.UTF-8' }, logs: join(this.options.home, 'check-logs'), signal: this.options.signal });

            stdout = result.stdout; stderr = result.stderr; await this.clean(member, entry.tip); passed = true;
          } catch (error: any) { this.options.signal.throwIfAborted(); stdout = error.stdout ?? ''; stderr = error.stderr || error.message; }

          checks.push({ member: entry.member, repository: entry.repository, candidate: entry.tip, passed, stdout, stderr, commands });
        }

        const passed = checks.every(check => check.passed);

        this.state.checked = passed ? identity : ''; this.state.approved = ''; this.state.feedback = passed ? '' : 'Bundle checks failed';
        await this.journal(value => ({ ...value, checks: [...(value.checks ?? []), { bundle: identity, passed, entries: checks }], check: { bundle: identity, passed, entries: checks } })); await this.save();

        return { passed };
      }

      case 'review-input': {
        this.state.approved = '';

        // Reuse this parent's reviewer origin, but require a new attempt-bound result.
        return super.operation(operation, args);
      }

      case 'assess': {
        await this.assertBundle(); const row = await this.validateTurn(args.session, 'review'), result = row.value.receipt.result!;
        const blockers: string[] = [];
        const judge = bundleReview.safeParse(result.result), approved = result.validation === 'valid' && judge.success && judge.data.bundle === this.state.candidate
          && judge.data.verdict === 'approve' && this.state.checked === this.state.candidate;

        if (result.validation !== 'valid') blockers.push(`Review result validation failed${typeof result.validation_error === 'string' && result.validation_error ? `: ${result.validation_error.slice(0, 2000)}` : ''}`);

        if (!judge.success) blockers.push('Invalid complete bundle review');
        else {
          if (judge.data.bundle !== this.state.candidate) blockers.push('Review bundle does not match current complete vector');
        }

        if (this.state.checked !== this.state.candidate) blockers.push('Bundle checks failed or are missing for current vector; use check-read to inspect retained stdout/stderr and correct the source');

        this.state.reviewer = args.session; this.state.approved = approved ? this.state.candidate : '';
        this.state.feedback = [blockers.length ? `Mechanical blockers:\n${blockers.join('\n')}` : '', judge.success && judge.data.feedback ? `Reviewer feedback:\n${judge.data.feedback}` : ''].filter(Boolean).join('\n\n');
        await this.journal(value => ({ ...value, reviews: [...(value.reviews ?? []), { bundle: this.state.candidate, approved, session: args.session, invocation: row.value.receipt.id, feedback: this.state.feedback }], review: { bundle: this.state.candidate, approved, session: args.session, invocation: row.value.receipt.id } })); await this.save();

        return { retry: !approved };
      }

      case 'integrate': {
        const bundle = structuredClone(await this.assertBundle()); let moved = false;
        const previousDelivery = (await this.options.authority.records.read(this.options.execution))!.value.receipt.result?.delivery as Delivery | undefined;

        if (previousDelivery && !previousDelivery.entries.every(entry => entry.state === 'rejected' || entry.state === 'known-unsent')) return { retry: false, moved: false }; // Never retarget delivered/ambiguous effects.

        if (previousDelivery) await this.journal(value => ({ ...value, publicationHistory: [...(value.publicationHistory ?? []), previousDelivery] }));

        this.integrating = true; this.conflicts = [];

        for (const entry of bundle.entries) {
          const member = this.member(entry.member), head = await this.bundleRemoteHead(member);

          if (head === this.destinationBases.get(member.member)) continue;

          await this.bundleGit(member, ['fetch', '--no-tags', member.remote, `refs/heads/${member.branch}`], true);

          if (await this.bundleGit(member, ['rev-parse', 'FETCH_HEAD']) !== head) throw Error('Destination moved during fetch');

          await this.bundleGit(member, ['merge-base', '--is-ancestor', entry.base, head]);
          const original = entry.tip;

          try { await this.bundleGit(member, ['-c', 'user.name=Workflow', '-c', 'user.email=workflow@localhost', 'merge', '--no-edit', head]); }
          catch {
            const paths = (await this.bundleGit(member, ['diff', '--name-only', '--diff-filter=U'])).split('\n').filter(Boolean);

            if (!paths.length || await this.bundleGit(member, ['rev-parse', 'MERGE_HEAD']) !== head) throw Error('Integration failed without retained merge conflict');

            this.conflicts.push({ member: member.member, original, destination: head, paths });
          }

          entry.destinationBase = head; entry.tip = await this.bundleGit(member, ['rev-parse', 'HEAD']); this.destinationBases.set(member.member, head); moved = true;
        }

        if (moved) { this.bundle = bundle; this.state.candidate = await submissionIdentity(bundle); this.state.checked = ''; this.state.approved = ''; this.state.integration++;

          if (!this.conflicts.length) await this.retainSubmission();

          await this.save(); }

        await this.journal(value => ({ ...value, integrationPending: { original: this.submitted, vector: bundle, conflicts: this.conflicts } }));

        return { retry: moved, moved, conflicts: this.conflicts };
      }

      case 'deliver': return this.deliverBundle();
      default: return super.operation(operation, args);
    }
  }
  private async retainSubmission() {
    const identity = this.state.candidate, submission = { identity, ...this.bundle!, submitted: this.submitted!,
      initial: this.members.map(({ member, repository, base, checkoutTip }) => ({ member, repository, base, tip: checkoutTip })),
      destinations: Object.fromEntries(this.destinationBases) };

    await this.journal(value => {
      const history = value.submissions ?? {};

      if (history[identity] && JSON.stringify(history[identity]) !== JSON.stringify(submission)) throw Error('Immutable Git bundle identity conflict');

      return { ...value, submission, submissions: { ...history, [identity]: submission } };
    });
  }
  private async currentCheck() {
    // Never present a previous vector's output as evidence for edited sources.
    if (!this.bundle) return null;

    try { await this.assertBundle(); } catch { return null; }

    const identity = await submissionIdentity(this.bundle);
    const check = (await this.options.authority.records.read(this.options.execution))!.value.receipt.result?.check as
      { bundle: string; passed: boolean; entries: { member: string; repository: string; candidate: string; passed: boolean; stdout: string; stderr: string; commands?: CheckCommand[] }[] } | undefined;

    if (!check || check.bundle !== identity || check.entries.length !== this.bundle.entries.length
      || !this.bundle.entries.every(entry => check.entries.some(row => row.member === entry.member && row.repository === entry.repository && row.candidate === entry.tip))) return null;

    return check;
  }
  private async checkDiagnostics() {
    const check = await this.currentCheck();

    return check ? { ...check, entries: check.entries.map(({ commands, ...row }) => ({ ...row, stdout: row.stdout.slice(-2000), stderr: row.stderr.slice(-2000), commands: commands?.map(({ stdout, stderr, ...command }) => ({ ...command, stdoutCharacters: stdout.length, stderrCharacters: stderr.length })) })) } : null;
  }
  protected override async reviewPayload() {
    const bundle = await this.assertBundle();

    return JSON.stringify({ task: (await this.options.authority.records.read(this.options.execution))!.value.receipt.resolved.intent.input.task,
      attempt: this.state.reviews, bundle, identity: await submissionIdentity(bundle), checkPassed: this.state.checked === this.state.candidate, feedback: this.state.feedback, checks: await this.checkDiagnostics() });
  }
  private async bundleRemoteHead(member: GitMember) { return (await this.bundleGit(member, ['ls-remote', member.remote, `refs/heads/${member.branch}`], true, true)).split(/\s/)[0]; }
  private async deliverBundle() {
    const bundle = await this.assertBundle(), identity = await submissionIdentity(bundle);
    let existing = (await this.options.authority.records.read(this.options.execution))!.value.receipt.result?.delivery as Delivery | undefined;

    if (existing && existing.bundle !== identity && existing.entries.every(entry => entry.state === 'known-unsent' || entry.state === 'rejected')) existing = undefined;

    if (existing && existing.bundle !== identity) throw Error('Publication bundle cannot change');

    if (!existing) {
      if (this.state.approved !== identity || this.state.checked !== identity) return { retry: true, rejected: true };

      for (const entry of bundle.entries) if (await this.bundleRemoteHead(this.member(entry.member)) !== this.destinationBases.get(entry.member)) return { retry: true, moved: true };
      existing = { bundle: identity, state: 'partial', entries: bundle.entries.map(entry => ({ member: entry.member, repository: entry.repository, branch: this.member(entry.member).branch,
        base: entry.base, checkoutTip: this.member(entry.member).checkoutTip, destinationBase: this.destinationBases.get(entry.member)!, candidate: this.submitted!.entries.find(item => item.member === entry.member)!.tip, integrated: entry.tip,
        key: digest([this.options.execution, 'git-publish', entry.member, identity]), state: 'known-unsent' })) };
      const initial = existing;

      await this.journal(value => { const prior = value.delivery as Delivery | undefined;

        if (prior && (!prior.entries.every(entry => entry.state === 'known-unsent' || entry.state === 'rejected')
          || !(value.publicationHistory as Delivery[] | undefined)?.some(item => JSON.stringify(item) === JSON.stringify(prior)))) throw Error('Existing publication intent');

        return { ...value, delivery: initial }; });
    }

    if (!existing) throw Error('Missing retained publication');

    for (let i = 0; i < existing.entries.length; i++) {
      const entry = existing.entries[i], member = this.member(entry.member);

      if (entry.state === 'delivered') continue;

      if (entry.state === 'known-unsent') {
        if (await this.bundleRemoteHead(member) !== entry.destinationBase) {
          if (existing.entries.every(item => item.state === 'known-unsent' || item.state === 'rejected')) return { retry: true, moved: true };

          throw Error('Unsent destination moved after partial publication; explicit reconciliation required');
        }

        const next: Delivery = structuredClone(existing);

        next.entries[i].state = 'attempted';
        await this.journal(value => { if (JSON.stringify(value.delivery) !== JSON.stringify(existing)) throw Error('Publication ownership changed');

          return { ...value, delivery: next }; });
        existing = next; await this.options.active();
        let rejected = false;

        try { if (this.pushMember) await this.pushMember(member, entry.integrated);
          else await this.bundleGit(member, ['push', '--porcelain', `--force-with-lease=refs/heads/${member.branch}:${entry.destinationBase}`, member.remote, `${entry.integrated}:refs/heads/${member.branch}`], true); }
        catch (error: any) {
          // Only Git's exact per-ref stale-lease report is proof of non-delivery.
          // Transport failure, missing ACK, generic stderr and injected exceptions
          // remain attempted. Never infer rejection from remote inequality alone.
          rejected = !this.pushMember && typeof error.stdout === 'string' && error.stdout.split('\n').some((line: string) =>
            line === `!\t${entry.integrated}:refs/heads/${member.branch}\t[rejected] (stale info)`);
        }

        const actual = await this.bundleRemoteHead(member);

        if (actual !== entry.integrated && rejected) {
          existing.entries[i].state = 'rejected'; const retained = structuredClone(existing);

          await this.journal(value => ({ ...value, delivery: retained }));

          if (existing.entries.every(item => item.state === 'known-unsent' || item.state === 'rejected')) return { retry: true, rejected: true };

          throw Error('Partial delivery with proven rejection; delivered entries cannot be rewritten');
        }
      }

      if (await this.bundleRemoteHead(member) !== entry.integrated) throw Error('Partial/uncertain Git publication; no automatic replay');

      existing.entries[i].state = 'delivered'; const retained = structuredClone(existing);

      await this.journal(value => ({ ...value, delivery: retained }));
    }

    existing.state = 'delivered'; const delivered = structuredClone(existing);

    await this.journal(value => ({ ...value, delivery: delivered })); this.state.delivered = identity; await this.save();

    return { ...delivered, retry: false };
  }
}
