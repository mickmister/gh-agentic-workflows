import { retainedCommand, evidenceWindow } from './retained-command.ts';
import { readFile, writeFile, lstat, mkdir } from 'node:fs/promises';
import { join, resolve, dirname, sep } from 'node:path';
import { z } from 'zod';
import { AdmissionAuthority, digest } from '../../workflow-tools/src/admission.ts';
import { path as safePath } from '../../workflow-tools/src/contracts.ts';
import type { DevelopmentProfile } from './local-profile.ts';

export type DevelopmentState = { cycle: number; integration: number; reviews: number; candidate: string; base: string; reviewer: string; implementer: string; checked: string; approved: string; feedback: string; delivered: string };
export class DevelopmentMechanics {
  state: DevelopmentState = { cycle: 0, integration: 0, reviews: 0, candidate: '', base: '', reviewer: '', implementer: '', checked: '', approved: '', feedback: '', delivered: '' };
  readonly options: {
    profile: Pick<DevelopmentProfile, 'source'>; authority: AdmissionAuthority; execution: string; directory: string; home: string;
    remote: string; signal: AbortSignal; active(): Promise<unknown>; networkEnv?: NodeJS.ProcessEnv;
    push?: (candidate: string) => Promise<void>;
  };
  constructor(options: { profile: Pick<DevelopmentProfile, 'source'>; authority: AdmissionAuthority; execution: string; directory: string; home: string;
    remote: string; signal: AbortSignal; active(): Promise<unknown>; networkEnv?: NodeJS.ProcessEnv;
    push?: (candidate: string) => Promise<void> }) { this.options = options; }
  private async git(args: string[], network = false, factual = false) {
    const { stdout } = await retainedCommand('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-C', this.options.directory, ...args], {
      env: { PATH: process.env.PATH, HOME: this.options.home, LANG: 'C.UTF-8', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_TERMINAL_PROMPT: '0', ...(network ? this.options.networkEnv : {}) }, logs: join(this.options.home, 'command-logs'),
      signal: factual ? undefined : this.options.signal });

    return stdout.trim();
  }
  async initialize() {
    const current = await this.options.authority.records.read(this.options.execution);
    const sources = current!.value.receipt.resolved.sources;

    if (sources.length !== 1 || sources[0].repository !== this.options.profile.source.repository || sources[0].repo !== this.options.profile.source.member) throw Error('Retained source grant mismatch');

    this.state.base = sources[0].commit;

    if (await this.git(['rev-parse', 'HEAD']) !== this.state.base) throw Error('Source checkout must match retained source pin');

    await this.save();
  }
  protected async save() { await writeFile(join(this.options.home, 'development-state.json'), JSON.stringify(this.state), { mode: 0o600 }); }
  /** Mechanical record CAS, not a workflow scheduling loop. Factual delivery
   * persists despite cancellation/deadline; it grants no permission for effects. */
  protected async journal(change: (value: Record<string, any>) => Record<string, any>) {
    for (let i = 0; i < 12; i++) {
      const current = await this.options.authority.records.read(this.options.execution);

      if (!current) throw Error('Missing execution');

      const result = change(structuredClone(current.value.receipt.result ?? {}));

      try { return await this.options.authority.update(current, { receipt: { ...current.value.receipt, result } }); }
      catch (error) { const after = await this.options.authority.records.read(this.options.execution);

        if (after?.version === current.version) throw error; }
    }

    throw Error('Journal contention; no new effect permitted');
  }
  async worker(policy: string, call: { name: string; args: Record<string, any> }): Promise<unknown> {
    await this.options.active();

    if (call.name !== 'workspace_operation' || call.args.area !== 'source') throw Error('Source capability denied');

    const { operation, args } = call.args;

    if (!['read', 'write', 'list'].includes(operation) || operation === 'write' && policy !== 'implementer') throw Error('Role policy denied');

    if (operation === 'list') return (await this.git(['ls-files'])).split('\n');

    const relative = safePath.parse(args?.path), target = resolve(this.options.directory, relative);

    if (!target.startsWith(resolve(this.options.directory) + sep)) throw Error('Outside source');

    // Every existing component must be a plain directory/file; never traverse a symlink.
    let cursor = this.options.directory;

    for (const part of relative.split('/')) { cursor = join(cursor, part); const stat = await lstat(cursor).catch((e: any) => { if (e.code !== 'ENOENT') throw e;

        return null; });

      if (stat?.isSymbolicLink() || stat && !stat.isFile() && !stat.isDirectory()) throw Error('Unsafe source entry'); }

    if (operation === 'read') return { ...evidenceWindow(await readFile(target, 'utf8'), args), candidate: this.state.candidate };

    if (typeof args?.text !== 'string') throw Error('Invalid write');

    if (relative.startsWith('.github/') || relative === '.gitmodules') throw Error('Deployment/control edits not admitted');

    await mkdir(dirname(target), { recursive: true }); await writeFile(target, args.text);

    return { written: relative };
  }
  async operation(operation: string, args: Record<string, any> = {}) {
    if (operation !== 'delivery-facts') await this.options.active();

    const s = this.state;

    switch (operation) {
      case 'begin':
        s.cycle++; s.checked = ''; s.approved = '';
        await this.save();

        return { generation: `cycle-${s.cycle}-integration-${s.integration}`, session: s.implementer,
          payload: JSON.stringify({ task: (await this.options.authority.records.read(this.options.execution))!.value.receipt.resolved.intent.input.task, feedback: s.feedback }) };

      case 'implemented': {
        s.implementer = await this.validateSession(args.session, 'implement'); await this.save();

        return {};
      }

      case 'freeze': {
        await this.git(['add', '-A']);

        if (await this.git(['diff', '--cached', '--name-only'])) await this.git(['-c', 'user.name=Workflow', '-c', 'user.email=workflow@localhost', 'commit', '-m', 'Workflow candidate']);

        s.candidate = await this.git(['rev-parse', 'HEAD']); s.checked = ''; s.approved = ''; await this.save();

        return { candidate: s.candidate };
      }

      case 'check': {
        if (!s.candidate || await this.git(['rev-parse', 'HEAD']) !== s.candidate || await this.git(['status', '--porcelain'])) throw Error('Candidate changed before checks');

        const argv = this.options.profile.source.check;
        let passed = false, stdout = '', stderr = '';

        try { const output = await retainedCommand(argv[0], argv.slice(1), { cwd: this.options.directory,
          env: { PATH: process.env.PATH, HOME: this.options.home, LANG: 'C.UTF-8' }, logs: join(this.options.home, 'check-logs'), signal: this.options.signal });

          stdout = output.stdout; stderr = output.stderr; passed = true;
        } catch (error: any) { stdout = error.stdout ?? ''; stderr = error.stderr ?? String(error.message); }

        if (await this.git(['status', '--porcelain']) || await this.git(['rev-parse', 'HEAD']) !== s.candidate) passed = false;

        s.checked = passed ? s.candidate : ''; s.feedback = passed ? '' : 'Candidate checks failed';
        await this.journal(result => ({ ...result, check: { candidate: s.candidate, passed, stdout, stderr } })); await this.save();

        return { passed };
      }

      case 'review-input': {
        s.reviews++; await this.save();

        return { session: s.reviewer, generation: `review-${s.cycle}-${s.integration}-${s.reviews}`, payload: await this.reviewPayload() };
      }

      case 'assess': {
        const row = await this.validateTurn(args.session, 'review');
        const result = row.value.receipt.result!;

        s.reviewer = args.session;
        const judge = z.strictObject({ candidate: z.string().regex(/^[a-f0-9]{40}$/), verdict: z.enum(['approve', 'reject']), feedback: z.string() }).safeParse(result.result);
        const approved = result.validation === 'valid' && judge.success && judge.data.candidate === s.candidate && judge.data.verdict === 'approve' && s.checked === s.candidate;

        s.approved = approved ? s.candidate : ''; s.feedback = judge.success ? judge.data.feedback : 'Review result invalid';
        await this.journal(value => ({ ...value, review: { candidate: s.candidate, invocation: row.value.receipt.id, session: s.reviewer, approved } }));
        await this.save();

        return { retry: !approved };
      }

      case 'integrate': {
        if (!s.candidate) throw Error('Missing candidate');

        const remote = await this.remoteHead();

        if (remote === s.base) return { retry: false, moved: false };

        s.integration++; await this.git(['fetch', '--no-tags', this.options.remote, `refs/heads/${this.options.profile.source.branch}`], true);

        if (await this.git(['rev-parse', 'FETCH_HEAD']) !== remote) throw Error('Destination moved during fetch');

        // Integrate only here, before another native check/review. Conflict is explicit failure.
        await this.git(['-c', 'user.name=Workflow', '-c', 'user.email=workflow@localhost', 'merge', '--no-edit', remote]);
        s.base = remote; s.candidate = await this.git(['rev-parse', 'HEAD']); s.checked = ''; s.approved = ''; await this.save();

        return { retry: true, moved: true };
      }

      case 'deliver': return this.deliver();
      case 'delivery-facts': return (await this.options.authority.records.read(this.options.execution))!.value.receipt.result ?? {};
      default: throw Error('Unknown development operation');
    }
  }
  protected async reviewPayload() {
    const task = (await this.options.authority.records.read(this.options.execution))!.value.receipt.resolved.intent.input.task;

    return JSON.stringify({ task, candidate: this.state.candidate, base: this.state.base, checkPassed: this.state.checked === this.state.candidate, feedback: this.state.feedback });
  }
  private async validateSession(session: string, role: string) { await this.validateTurn(session, role);

    return session; }
  protected async validateTurn(session: string, role: string) {
    if (!/^session:[a-f0-9]{64}$/.test(session)) throw Error('Invalid native session');

    const origin = await this.options.authority.records.read(session.slice(8));
    const row = origin?.value.session && await this.options.authority.records.read(origin.value.session.head);
    const input = row?.value.receipt.resolved.intent.input;
    const expectedPayload = role === 'review' ? await this.reviewPayload() : null;

    if (!row || row.value.receipt.state !== 'completed' || input?.execution_ref !== this.options.execution || input.invocation_key !== role
      || role === 'review' && input.payload !== expectedPayload) throw Error('Review/worker completion not bound to this candidate');

    if (!row.value.sealedResult || !row.value.receipt.result?.result_receipt) throw Error('Worker result pending: agent_result_submit receipt required');

    return row;
  }
  private async remoteHead() { return (await this.git(['ls-remote', this.options.remote, `refs/heads/${this.options.profile.source.branch}`], true, true)).split(/\s/)[0]; }
  private async deliver() {
    const s = this.state, { authority, execution } = this.options;
    const existing = (await authority.records.read(execution))!.value.receipt.result?.delivery as any;

    if (existing) {
      if (existing.candidate !== s.candidate) throw Error('Original publication intent cannot change');

      if (existing.state === 'delivered') return existing;

      // Read-only reconcile original attempted effect; never push again.
      if (await this.remoteHead() === existing.candidate) return this.retainDelivered(existing);

      throw Error('Publication uncertain; automatic replay forbidden');
    }

    if (!s.candidate) throw Error('Missing candidate');

    if (s.approved !== s.candidate || s.checked !== s.candidate) return { retry: true, rejected: true };

    if (await this.remoteHead() !== s.base) return { retry: true, moved: true };

    const intent = { key: digest([execution, 'publish']), repository: this.options.profile.source.repository,
      branch: this.options.profile.source.branch, candidate: s.candidate, base: s.base, state: 'attempted' };

    await this.journal(value => { if (value.delivery) throw Error('Existing original effect');

      return { ...value, delivery: intent }; });
    await this.options.active(); // after durable original intent, before effect

    try {
      if (this.options.push) await this.options.push(s.candidate);
      else await this.git(['push', this.options.remote, `${s.candidate}:refs/heads/${intent.branch}`], true);
    } catch { /* Ambiguous ACK: only read-only reconciliation below. */ }

    if (await this.remoteHead() !== s.candidate) throw Error('Publication uncertain or rejected; no automatic effect replay');

    return this.retainDelivered(intent);
  }
  private async retainDelivered(intent: any) {
    const delivery = { ...intent, state: 'delivered' };

    await this.journal(value => ({ ...value, delivery }));
    this.state.delivered = intent.candidate;
    // A local/report failure cannot erase the already retained remote fact.
    await this.save();

    return { ...delivery, retry: false };
  }
}
