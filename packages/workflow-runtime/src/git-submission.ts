import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, mkdir, lstat } from 'node:fs/promises';
import { join, resolve, dirname, sep } from 'node:path';
import { z } from 'zod';
import { path as safePath } from '../../workflow-tools/src/contracts.ts';
import { sourceSubmission, submissionIdentity, bundleReview, type SourceSubmission } from '../../workflow-tools/src/source-submission.ts';
import { digest } from '../../workflow-tools/src/admission.ts';
import { DevelopmentMechanics } from './development-mechanics.ts';
const exec = promisify(execFile);
export type GitMember = { member: string; repository: string; branch: string; base: string; checkoutTip: string; directory: string; remote: string; check: string[] };
type Delivery = { bundle: string; entries: Landing[]; state: string };
type Landing = { member: string; repository: string; branch: string; base: string; checkoutTip: string; destinationBase: string; candidate: string; integrated: string;
  state: 'known-unsent' | 'attempted' | 'delivered'; key: string };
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
  private readonly inspected = new Set<string>();
  constructor(options: ConstructorParameters<typeof DevelopmentMechanics>[0] & { members: GitMember[]; pushMember?: (member: GitMember, tip: string) => Promise<void> }) {
    super(options); this.members = [...options.members].sort((a, b) => a.member.localeCompare(b.member)); this.pushMember = options.pushMember;
  }
  private async bundleGit(member: GitMember, args: string[], network = false, factual = false) {
    const { stdout } = await exec('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=never', '-C', member.directory, ...args], {
      env: { PATH: process.env.PATH, HOME: this.options.home, LANG: 'C.UTF-8', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
        ...(network ? this.options.networkEnv : {}) }, timeout: 30000, maxBuffer: 256000, signal: factual ? undefined : this.options.signal });
    return stdout.trim();
  }
  private member(raw: unknown) { const value = this.members.find(member => member.member === raw); if (!value) throw Error('Source member denied'); return value; }
  override async initialize() {
    const retained = (await this.options.authority.records.read(this.options.execution))!.value.receipt.resolved.sources;
    if (retained.length !== this.members.length || !this.members.length || this.members.length > 16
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
    this.busy = true; try { return await work(); } finally { this.busy = false; }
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
      const commits = (await this.bundleGit(member, ['rev-list', '--max-count=129', `${entry.base}..${entry.tip}`])).split('\n').filter(Boolean);
      if (commits.length > 128) throw Error('Commit inspection bound exceeded');
      const paths = (await this.bundleGit(member, ['diff', '--name-only', entry.base, entry.tip])).split('\n');
      if (paths.some(path => path === '.gitmodules' || path.startsWith('.github/'))) throw Error('Deployment/control changes denied');
      if (current) await this.clean(member, entry.tip);
    }
    return value;
  }
  private async assertBundle() { if (!this.bundle) throw Error('Implementer must submit Git refs'); return this.validate(this.bundle); }
  override async worker(policy: string, call: { name: string; args: Record<string, any> }) {
    await this.options.active();
    if (call.name !== 'workspace_operation' || call.args.area !== 'source') throw Error('Source capability denied');
    const operation = String(call.args.operation), args = call.args.args ?? {};
    if (!['implementer', 'reviewer'].includes(policy)) throw Error('Role denied');
    if (operation === 'git-submit') {
      if (policy !== 'implementer') throw Error('Read-only reviewer');
      return this.locked(async () => { const bundle = await this.validate(args); this.bundle = structuredClone(bundle); this.submitted = structuredClone(bundle);
        this.state.candidate = await submissionIdentity(bundle); this.state.checked = ''; this.state.approved = ''; await this.save(); return { bundle, identity: this.state.candidate }; });
    }
    const member = this.member(args.member);
    if (operation === 'git-status') return { member: member.member, base: this.bases.get(member.member), checkoutTip: member.checkoutTip, destinationBase: this.destinationBases.get(member.member), tip: await this.bundleGit(member, ['rev-parse', 'HEAD']), status: await this.bundleGit(member, ['status', '--porcelain']) };
    if (['git-log', 'git-diff', 'git-show'].includes(operation)) {
      const bundle = await this.assertBundle(), entry = bundle.entries.find(entry => entry.member === member.member)!;
      const commits = (await this.bundleGit(member, ['rev-list', '--max-count=129', `${entry.base}..${entry.tip}`])).split('\n').filter(Boolean);
      if (commits.length > 128) throw Error('Commit inspection bound exceeded');
      const destinationBase = this.destinationBases.get(member.member)!;
      if (operation === 'git-log') {
        const log = await this.bundleGit(member, ['log', '--max-count=128', '--format=%H %P %s', `${entry.base}..${entry.tip}`]);
        if (policy === 'reviewer') this.inspected.add(`${this.state.candidate}:${member.member}:log`);
        return { bundle: this.state.candidate, member: member.member, log };
      }
      if (operation === 'git-show') {
        const commit = z.string().regex(/^[a-f0-9]{40}$/).parse(args.commit);
        if (!commits.includes(commit)) throw Error('Commit outside submission');
        const diff = await this.bundleGit(member, ['show', '--format=fuller', '--no-ext-diff', '--no-textconv', commit, '--']);
        if (policy === 'reviewer') this.inspected.add(`${this.state.candidate}:${member.member}:${commit}`);
        return { bundle: this.state.candidate, member: member.member, diff };
      }
      const diff = await this.bundleGit(member, ['diff', '--no-ext-diff', '--no-textconv', entry.base, entry.tip, '--']);
      const integratedDiff = await this.bundleGit(member, ['diff', '--no-ext-diff', '--no-textconv', destinationBase, entry.tip, '--']);
      if (policy === 'reviewer') this.inspected.add(`${this.state.candidate}:${member.member}:aggregate`);
      return { bundle: this.state.candidate, member: member.member, base: entry.base, destinationBase, diff, integratedDiff };
    }
    if (operation === 'git-commit') {
      if (policy !== 'implementer') throw Error('Read-only reviewer');
      return this.locked(async () => {
        const message = z.string().min(1).max(2000).parse(args.message);
        await this.bundleGit(member, ['add', '-A', '--', '.', ':!.github', ':!.gitmodules']);
        if (!await this.bundleGit(member, ['diff', '--cached', '--name-only'])) throw Error('No staged source change');
        await this.bundleGit(member, ['-c', 'user.name=Workflow', '-c', 'user.email=workflow@localhost', 'commit', '-m', message]);
        this.bundle = undefined; this.state.checked = ''; this.state.approved = ''; return { member: member.member, tip: await this.bundleGit(member, ['rev-parse', 'HEAD']) };
      });
    }
    if (!['read', 'write', 'list'].includes(operation) || operation === 'write' && policy !== 'implementer') throw Error('Role policy denied');
    if (operation === 'list') return (await this.bundleGit(member, ['ls-files'])).split('\n');
    const relative = safePath.parse(args.path), target = resolve(member.directory, relative);
    if (!target.startsWith(resolve(member.directory) + sep) || relative.split('/').some(part => part.toLowerCase() === '.git')) throw Error('Git metadata/outside source denied');
    let cursor = member.directory;
    for (const part of relative.split('/')) { cursor = join(cursor, part); const info = await lstat(cursor).catch((e: any) => { if (e.code !== 'ENOENT') throw e; return null; });
      if (info?.isSymbolicLink() || info && !info.isDirectory() && !info.isFile()) throw Error('Unsafe source entry'); }
    if (operation === 'read') { if ((await lstat(target)).size > 128000) throw Error('File bound'); return { text: await readFile(target, 'utf8') }; }
    if (relative.startsWith('.github/') || relative === '.gitmodules' || typeof args.text !== 'string' || Buffer.byteLength(args.text) > 128000) throw Error('Source write denied');
    return this.locked(async () => { await mkdir(dirname(target), { recursive: true }); await writeFile(target, args.text); this.bundle = undefined; this.state.checked = ''; this.state.approved = ''; return { written: relative, member: member.member }; });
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
            sources: this.members.map(({ member, repository, checkoutTip }) => ({ member, repository, base: this.bases.get(member), checkoutTip, destinationBase: this.destinationBases.get(member) })), feedback: this.state.feedback }) };
      }
      case 'freeze': { const bundle = await this.assertBundle(); this.state.candidate = await submissionIdentity(bundle); await this.retainSubmission(); await this.save(); return { bundle: this.state.candidate }; }
      case 'check': {
        const bundle = await this.assertBundle(), identity = await submissionIdentity(bundle), checks: { member: string; repository: string; candidate: string; passed: boolean; stdout: string; stderr: string }[] = [];
        for (const entry of bundle.entries) {
          const member = this.member(entry.member); let passed = false, stdout = '', stderr = '';
          try { const result = await exec(member.check[0], member.check.slice(1), { cwd: member.directory, env: { PATH: process.env.PATH, HOME: this.options.home, LANG: 'C.UTF-8' }, timeout: 60000, maxBuffer: 128000, signal: this.options.signal });
            stdout = result.stdout; stderr = result.stderr; await this.clean(member, entry.tip); passed = true;
          } catch (error: any) { stderr = error.stderr ?? error.message; }
          checks.push({ member: entry.member, repository: entry.repository, candidate: entry.tip, passed, stdout: stdout.slice(0, 16000), stderr: stderr.slice(0, 16000) });
        }
        const passed = checks.every(check => check.passed); this.state.checked = passed ? identity : ''; this.state.approved = ''; this.state.feedback = passed ? '' : 'Bundle checks failed';
        await this.journal(value => ({ ...value, check: { bundle: identity, passed, entries: checks } })); await this.save(); return { passed };
      }
      case 'review-input': { this.inspected.clear(); return super.operation(operation, args); }
      case 'assess': {
        await this.assertBundle(); const row = await this.validateTurn(args.session, 'review'), result = row.value.receipt.result!;
        let inspected = true;
        for (const entry of this.bundle!.entries) {
          const commits = (await this.bundleGit(this.member(entry.member), ['rev-list', '--max-count=129', `${entry.base}..${entry.tip}`])).split('\n').filter(Boolean);
          if (commits.length > 128 || ![...commits, 'aggregate', 'log'].every(ref => this.inspected.has(`${this.state.candidate}:${entry.member}:${ref}`))) inspected = false;
        }
        const judge = bundleReview.safeParse(result.result), approved = inspected && result.validation === 'valid' && judge.success && judge.data.bundle === this.state.candidate
          && judge.data.verdict === 'approve' && this.state.checked === this.state.candidate;
        this.state.reviewer = args.session; this.state.approved = approved ? this.state.candidate : ''; this.state.feedback = judge.success ? judge.data.feedback : 'Invalid complete bundle review';
        await this.journal(value => ({ ...value, review: { bundle: this.state.candidate, approved, session: args.session, invocation: row.value.receipt.id } })); await this.save(); return { retry: !approved };
      }
      case 'integrate': {
        const bundle = structuredClone(await this.assertBundle()); let moved = false;
        if ((await this.options.authority.records.read(this.options.execution))!.value.receipt.result?.delivery) return { retry: false, moved: false }; // Never retarget attempted effects.
        for (const entry of bundle.entries) {
          const member = this.member(entry.member), head = await this.bundleRemoteHead(member);
          if (head === this.destinationBases.get(member.member)) continue;
          await this.bundleGit(member, ['fetch', '--no-tags', member.remote, `refs/heads/${member.branch}`], true);
          if (await this.bundleGit(member, ['rev-parse', 'FETCH_HEAD']) !== head) throw Error('Destination moved during fetch');
          await this.bundleGit(member, ['merge-base', '--is-ancestor', entry.base, head]);
          await this.bundleGit(member, ['-c', 'user.name=Workflow', '-c', 'user.email=workflow@localhost', 'merge', '--no-edit', head]);
          entry.destinationBase = head; entry.tip = await this.bundleGit(member, ['rev-parse', 'HEAD']); this.destinationBases.set(member.member, head); moved = true;
        }
        if (moved) { this.bundle = bundle; this.state.candidate = await submissionIdentity(bundle); this.state.checked = ''; this.state.approved = ''; this.state.integration++; await this.retainSubmission(); await this.save(); }
        return { retry: moved, moved };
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
  protected override async reviewPayload() {
    const bundle = await this.assertBundle();
    return JSON.stringify({ task: (await this.options.authority.records.read(this.options.execution))!.value.receipt.resolved.intent.input.task,
      bundle, identity: await submissionIdentity(bundle), checkPassed: this.state.checked === this.state.candidate, feedback: this.state.feedback });
  }
  private async bundleRemoteHead(member: GitMember) { return (await this.bundleGit(member, ['ls-remote', member.remote, `refs/heads/${member.branch}`], true, true)).split(/\s/)[0]; }
  private async deliverBundle() {
    const bundle = await this.assertBundle(), identity = await submissionIdentity(bundle);
    let existing = (await this.options.authority.records.read(this.options.execution))!.value.receipt.result?.delivery as Delivery | undefined;
    if (existing && existing.bundle !== identity) throw Error('Publication bundle cannot change');
    if (!existing) {
      if (this.state.approved !== identity || this.state.checked !== identity) return { retry: true, rejected: true };
      for (const entry of bundle.entries) if (await this.bundleRemoteHead(this.member(entry.member)) !== this.destinationBases.get(entry.member)) return { retry: true, moved: true };
      existing = { bundle: identity, state: 'partial', entries: bundle.entries.map(entry => ({ member: entry.member, repository: entry.repository, branch: this.member(entry.member).branch,
        base: entry.base, checkoutTip: this.member(entry.member).checkoutTip, destinationBase: this.destinationBases.get(entry.member)!, candidate: this.submitted!.entries.find(item => item.member === entry.member)!.tip, integrated: entry.tip,
        key: digest([this.options.execution, 'git-publish', entry.member]), state: 'known-unsent' })) };
      const initial = existing; await this.journal(value => { if (value.delivery) throw Error('Existing publication intent'); return { ...value, delivery: initial }; });
    }
    if (!existing) throw Error('Missing retained publication');
    for (let i = 0; i < existing.entries.length; i++) {
      const entry = existing.entries[i], member = this.member(entry.member);
      if (entry.state === 'delivered') continue;
      if (entry.state === 'known-unsent') {
        if (await this.bundleRemoteHead(member) !== entry.destinationBase) throw Error('Unsent destination moved after bundle publication began; explicit reconciliation required');
        const next: Delivery = structuredClone(existing); next.entries[i].state = 'attempted';
        await this.journal(value => { if (JSON.stringify(value.delivery) !== JSON.stringify(existing)) throw Error('Publication ownership changed'); return { ...value, delivery: next }; });
        existing = next; await this.options.active();
        try { if (this.pushMember) await this.pushMember(member, entry.integrated);
          else await this.bundleGit(member, ['push', `--force-with-lease=refs/heads/${member.branch}:${entry.destinationBase}`, member.remote, `${entry.integrated}:refs/heads/${member.branch}`], true); } catch { /* Only factual reconciliation; never retry attempted push. */ }
      }
      if (await this.bundleRemoteHead(member) !== entry.integrated) throw Error('Partial/uncertain Git publication; no automatic replay');
      existing.entries[i].state = 'delivered'; const retained = structuredClone(existing);
      await this.journal(value => ({ ...value, delivery: retained }));
    }
    existing.state = 'delivered'; const delivered = structuredClone(existing);
    await this.journal(value => ({ ...value, delivery: delivered })); this.state.delivered = identity; await this.save(); return { ...delivered, retry: false };
  }
}
