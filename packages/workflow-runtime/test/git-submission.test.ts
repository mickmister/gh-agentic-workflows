// Real Git, private local bare repositories, controlled publication ACKs. No live effects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { AdmissionAuthority, decodeRecord, encodeRecord, type Versioned } from '../../workflow-tools/src/admission.ts';
import { submissionIdentity } from '../../workflow-tools/src/source-submission.ts';
import { checkoutRemotePin } from '../src/remote-checkout.ts';
import { GitSubmissionMechanics, type GitMember } from '../src/git-submission.ts';
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', '-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
async function fixture(invalid?: 'base' | 'tip' | 'foreign', productionPush = false) {
  const root = await mkdtemp(join(tmpdir(), 'git-vector-')), home = join(root, 'home'); await mkdir(home);
  const members: GitMember[] = [];
  for (const member of ['app', 'lib']) {
    const directory = join(root, member), remote = join(root, `${member}.git`); await mkdir(directory); await mkdir(remote);
    git(directory, 'init', '-qb', 'main'); await writeFile(join(directory, 'value'), 'base'); git(directory, 'add', '.'); git(directory, 'commit', '-qm', 'base');
    git(remote, 'init', '--bare', '-q'); git(directory, 'push', remote, 'HEAD:main');
    members.push({ member, repository: `fixture/${member}`, base: git(directory, 'rev-parse', 'HEAD'), checkoutTip: git(directory, 'rev-parse', 'HEAD'), branch: 'main', directory, remote, check: [process.execPath, '-e', 'if(process.env.REMOTE_S3_SECRET_ACCESS_KEY)process.exit(1)'] });
  }
  const rows = new Map<string, Versioned>(); let sequence = 0;
  const authority = new AdmissionAuthority({ async read(id) { return structuredClone(rows.get(id) ?? null); }, async replace(id, expected, value) {
    if ((rows.get(id)?.version ?? null) !== expected) return null;
    const row = { value: decodeRecord(encodeRecord(value)), version: String(++sequence) }; rows.set(id, row); return structuredClone(row);
  } });
  const pin = { repository: 'fixture/runtime', commit: 'a'.repeat(40), path: 'package.json' };
  const parent = await authority.admit('github:1', { id: 'parent', workspace: 'one', state: 'running', resolved: { intent: { workspace: 'one', key: 'git', workflow: 'development', input: { task: 'test', repos: ['app', 'lib'] } }, runtime: pin, definition: pin,
    sources: members.map(member => ({ repo: member.member, repository: member.repository, commit: member.base, base: member.base })),
    policies: { standaloneResult: 'receipt', onboardingStorage: 'configured-store', workflowPublication: 'explicit' } } });
  const wrapper = join(root, 'bin'); await mkdir(wrapper);
  if (productionPush) await writeFile(join(wrapper, 'git'), `#!${process.execPath}\nconst fs=require('fs'),cp=require('child_process'),marker=${JSON.stringify(join(root, 'race.json'))};
if(process.argv.includes('push')&&fs.existsSync(marker)){const advance=JSON.parse(fs.readFileSync(marker));fs.unlinkSync(marker);cp.execFileSync('/usr/bin/git',['-C',advance,'push','origin','main'],{stdio:'ignore'});}
const result=cp.spawnSync('/usr/bin/git',process.argv.slice(2),{stdio:'inherit'});process.exit(result.status??1);\n`, { mode: 0o700 });
  const pushes: string[] = []; let lost = false, blocked = false;
  const mechanics = new GitSubmissionMechanics({ authority, execution: parent.current.value.receipt.id, home, directory: members[0].directory, remote: members[0].remote, members,
    profile: { source: { ...members[0], effects: ['read', 'edit', 'check', 'publish'] } }, signal: AbortSignal.timeout(60000), async active() {}, networkEnv: { GIT_ALLOW_PROTOCOL: 'file', ...(productionPush ? { PATH: `${wrapper}:${process.env.PATH}` } : {}) },
    ...(productionPush ? {} : { async pushMember(member: GitMember, tip: string) { pushes.push(member.member); if (blocked && member.member === 'lib') throw Error('fixture before send/unknown'); git(member.directory, 'push', member.remote, `${tip}:main`); if (lost) throw Error('fixture ACK lost'); } }) });
  if (invalid) {
    if (invalid === 'base') { const member = members[0]; git(member.directory, 'checkout', '--orphan', 'unrelated'); git(member.directory, 'commit', '--allow-empty', '-qm', 'unrelated'); member.base = git(member.directory, 'rev-parse', 'HEAD'); git(member.directory, 'checkout', '--detach', member.checkoutTip);
      const row = (await authority.records.read(parent.current.value.receipt.id))!; row.value.receipt.resolved.sources[0].base = member.base;
      // Controlled retained distinct pin; initialize must verify real ancestry.
      rows.set(row.value.receipt.id, row);
    } else if (invalid === 'tip') git(members[0].directory, 'commit', '--allow-empty', '-qm', 'stale checkout');
    else members[0].repository = 'foreign/source';
    await assert.rejects(mechanics.initialize());
    assert.equal(git(members[0].remote, 'rev-parse', 'refs/heads/main'), members[0].checkoutTip);
    await rm(root, { recursive: true, force: true }); return undefined!;
  }
  await mechanics.initialize();
  const call = (role: string, operation: string, args: unknown) => mechanics.worker(role, { name: 'workspace_operation', args: { area: 'source', operation, args } });
  const submit = async () => { const entries = members.map(member => ({ member: member.member, repository: member.repository, base: mechanics.bases.get(member.member)!, tip: git(member.directory, 'rev-parse', 'HEAD') }));
    await call('implementer', 'git-submit', { entries }); await mechanics.operation('freeze'); return { entries }; };
  return { root, members, rows, mechanics, call, submit, pushes, authority, execution: parent.current.value.receipt.id, setLost() { lost = true; }, block() { blocked = true; } };
}
test('production HTTPS checkout fetches real complete ancestry; nonancestor base refuses before source work', async () => {
  const f = await fixture();
  try {
    const member = f.members[0], base = member.base;
    for (const text of ['human one', 'human two']) { await writeFile(join(member.directory, 'value'), text); git(member.directory, 'add', '.'); git(member.directory, 'commit', '-qm', text); }
    const tip = git(member.directory, 'rev-parse', 'HEAD'); git(member.directory, 'push', member.remote, 'HEAD:wip');
    // Controlled transport rewrite is test-only; production helper still builds
    // canonical App-token HTTPS, never a manifest transport or local fallback.
    const env = { PATH: process.env.PATH, HOME: f.root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `url.${member.remote}.insteadOf`, GIT_CONFIG_VALUE_0: 'https://github.com/fixture/app.git' };
    const target = join(f.root, 'fresh-checkout'); await checkoutRemotePin('fixture/app', tip, target, env, base);
    assert.equal(git(target, 'rev-list', '--count', `${base}..HEAD`), '2');
    assert.ok(git(target, 'diff', base, tip).includes('+human two'));
    await assert.rejects(checkoutRemotePin('fixture/app', base, join(f.root, 'bad-checkout'), env, tip));
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
test('nonancestor admitted base, stale checkout and foreign source reject at initialization before agent effects', async () => {
  for (const invalid of ['base', 'tip', 'foreign'] as const) await fixture(invalid);
});
test('agent Git bundle preserves layered WIP; reviewer inspects each commit and aggregate, read-only, complete vector and stale tips fenced', async () => {
  const f = await fixture(); try {
    for (const [member, text] of [['app', 'wip1'], ['app', 'wip2'], ['lib', 'library']]) {
      await f.call('implementer', 'write', { member, path: 'value', text }); await f.call('implementer', 'git-commit', { member, message: text });
    }
    const bundle = await f.submit(), identity = await submissionIdentity(bundle);
    assert.equal(identity, f.mechanics.state.candidate);
    const log = await f.call('reviewer', 'git-log', { member: 'app' }) as any;
    assert.equal(log.log.split('\n').length, 2);
    for (const line of log.log.split('\n')) assert.ok((await f.call('reviewer', 'git-show', { member: 'app', commit: line.split(' ')[0] }) as any).diff.includes('value'));
    for (const member of ['app', 'lib']) assert.ok((await f.call('reviewer', 'git-diff', { member }) as any).diff.includes('value'));
    await assert.rejects(f.call('reviewer', 'git-commit', { member: 'app', message: 'bad' }), /Read-only/);
    await assert.rejects(f.call('reviewer', 'git-submit', bundle), /Read-only/);
    await assert.rejects(f.call('implementer', 'write', { member: 'app', path: '.git/config', text: 'bad' }), /Git metadata|Expected bounded/);
    await assert.rejects(f.call('implementer', 'write', { member: 'app', path: '.github/workflows/no.yml', text: 'bad' }), /denied/);
    await assert.rejects(f.call('implementer', 'git-submit', { entries: bundle.entries.slice(0, 1) }), /Incomplete/);
    await assert.rejects(f.call('implementer', 'git-submit', { entries: bundle.entries.map(entry => ({ ...entry, base: entry.tip })) }), /Wrong/);
    await assert.rejects(f.call('implementer', 'git-submit', { entries: bundle.entries.map(entry => ({ ...entry, repository: `foreign/${entry.member}` })) }), /Wrong/);
    assert.deepEqual(await f.mechanics.operation('check'), { passed: true });
    const reviewInput = await f.mechanics.operation('review-input');
    const judged = async (bundle: string, key: string) => {
      const session = 'session:' + 'c'.repeat(64);
      const child = await f.authority.admit('github:1', { id: key, workspace: 'one', state: 'running', resolved: {
        ...(await f.authority.records.read(f.execution))!.value.receipt.resolved,
        intent: { workspace: 'one', key, workflow: 'agent-invocation', input: { execution_ref: f.execution, invocation_key: 'review', payload: JSON.stringify({ ...JSON.parse(reviewInput.payload), feedback: f.mechanics.state.feedback }) } } } });
      await f.authority.update(child.current, { receipt: { ...child.current.value.receipt, state: 'completed', result: { validation: 'valid', result: { bundle, verdict: 'approve', feedback: '' } } } });
      const origin = await f.authority.records.read('c'.repeat(64));
      // Controlled session pointer only; real native prefix/identity is qualified
      // separately by remote-native.test.ts, not fabricated as an admitted origin.
      f.rows.set('c'.repeat(64), { version: 'fixture', value: { ...child.current.value,
        session: { ...(origin?.value.session ?? { harness: 'pi', nativeId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', parent: f.execution, prefixDigest: 'd'.repeat(64), bytes: 1 }), head: child.current.value.receipt.id } } });
      return f.mechanics.operation('assess', { session });
    };
    assert.equal((await judged('0'.repeat(64), 'wrong-vector')).retry, true);
    assert.equal((await judged(identity, 'uninspected-vector')).retry, true);
    let omitted: { member: string; commit: string } | undefined;
    for (const member of ['app', 'lib']) {
      const log = await f.call('reviewer', 'git-log', { member }) as any;
      for (const line of log.log.split('\n').filter(Boolean)) {
        const commit = line.split(' ')[0];
        if (!omitted) omitted = { member, commit };
        else await f.call('reviewer', 'git-show', { member, commit });
      }
      await f.call('reviewer', 'git-diff', { member });
    }
    assert.equal((await judged(identity, 'omitted-one-wip')).retry, true);
    await f.call('reviewer', 'git-show', omitted!);
    assert.equal((await judged(identity, 'inspected-vector')).retry, false);
    git(f.members[0].directory, 'commit', '--allow-empty', '-qm', 'changed');
    await assert.rejects(f.call('implementer', 'git-submit', bundle), /changed/);
    await assert.rejects(f.mechanics.operation('check'), /changed/);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
test('concrete check errors reach both native payloads only for the exact current vector, without inherited credentials', async () => {
  const f = await fixture(); try {
    for (const member of f.members) {
      member.check = [process.execPath, '-e', "if(process.env.DEVFRAME_AGENT_TOKEN||process.env.AWS_SECRET_ACCESS_KEY)throw Error('credential leak');console.error('Concrete build failure: missing generated module');process.exit(17)"];
      await f.call('implementer', 'write', { member: member.member, path: 'value', text: 'candidate' });
      await f.call('implementer', 'git-commit', { member: member.member, message: 'candidate' });
    }
    await f.submit(); assert.deepEqual(await f.mechanics.operation('check'), { passed: false });
    for (const operation of ['review-input', 'begin']) {
      const payload = JSON.parse((await f.mechanics.operation(operation)).payload);
      assert.equal(payload.checks.bundle, f.mechanics.state.candidate);
      assert.match(payload.checks.entries[0].stderr, /Concrete build failure: missing generated module/);
      assert.doesNotMatch(payload.checks.entries[0].stderr, /credential leak/);
    }
    await f.call('implementer', 'write', { member: 'app', path: 'value', text: 'new candidate' });
    assert.equal(JSON.parse((await f.mechanics.operation('begin')).payload).checks, null);
    await f.call('implementer', 'git-commit', { member: 'app', message: 'correction' }); await f.submit();
    assert.equal(JSON.parse((await f.mechanics.operation('review-input')).payload).checks, null);
    assert.equal(JSON.parse((await f.mechanics.operation('begin')).payload).checks, null);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
test('moved destination integrates exact trees and invalidates review/checks; lost ACK reconciles without duplicate Git pushes', async () => {
  const f = await fixture(); try {
    await f.call('implementer', 'write', { member: 'app', path: 'value', text: 'candidate' }); await f.call('implementer', 'git-commit', { member: 'app', message: 'candidate' }); await f.submit();
    await f.mechanics.operation('check'); f.mechanics.state.approved = f.mechanics.state.candidate;
    const advance = join(f.root, 'advance'); git(f.root, 'clone', f.members[0].remote, advance); git(advance, 'checkout', 'main');
    await writeFile(join(advance, 'other'), 'destination'); git(advance, 'add', '.'); git(advance, 'commit', '-qm', 'advance'); git(advance, 'push', 'origin', 'main');
    assert.equal((await f.mechanics.operation('deliver')).moved, true);
    assert.equal((await f.mechanics.operation('integrate')).moved, true);
    assert.equal(f.mechanics.state.checked, ''); assert.equal(f.mechanics.state.approved, '');
    assert.equal((await f.mechanics.operation('deliver')).rejected, true);
    await f.mechanics.operation('check'); f.mechanics.state.approved = f.mechanics.state.candidate; f.setLost();
    const result = await f.mechanics.operation('deliver'); assert.equal(result.state, 'delivered'); assert.equal(result.entries.length, 2);
    assert.notEqual(result.entries[0].candidate, result.entries[0].integrated);
    await f.mechanics.operation('deliver'); assert.deepEqual(f.pushes, ['app', 'lib']);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
test('actual porcelain stale-lease rejection is retained, reconciled read-only, reintegrated and requalified without replay', async () => {
  const f = await fixture(undefined, true); try {
    await f.call('implementer', 'write', { member: 'app', path: 'value', text: 'candidate' });
    await f.call('implementer', 'git-commit', { member: 'app', message: 'candidate' }); await f.submit();
    await f.mechanics.operation('check'); f.mechanics.state.approved = f.mechanics.state.candidate;
    const member = f.members[0], advance = join(f.root, 'advance'); git(f.root, 'clone', member.remote, advance); git(advance, 'checkout', 'main');
    await writeFile(join(advance, 'other'), 'concurrent destination'); git(advance, 'add', '.'); git(advance, 'commit', '-qm', 'concurrent');
    await writeFile(join(f.root, 'race.json'), JSON.stringify(advance));
    assert.equal((await f.mechanics.operation('deliver')).retry, true);
    const rejected = (await f.authority.records.read(f.execution))!.value.receipt.result!.delivery as any;
    assert.equal(rejected.entries[0].state, 'rejected');
    assert.equal(git(member.remote, 'rev-parse', 'refs/heads/main'), git(advance, 'rev-parse', 'HEAD'));
    assert.equal((await f.mechanics.operation('integrate')).moved, true);
    assert.equal((await f.mechanics.operation('deliver')).rejected, true); // Old approval cannot authorize integrated tree.
    await f.mechanics.operation('check'); f.mechanics.state.approved = f.mechanics.state.candidate;
    const result = await f.mechanics.operation('deliver'); assert.equal(result.state, 'delivered');
    assert.notEqual(result.entries[0].key, rejected.entries[0].key);
    assert.equal(((await f.authority.records.read(f.execution))!.value.receipt.result!.publicationHistory as any[])[0].entries[0].state, 'rejected');
    assert.equal(git(member.directory, 'merge-base', '--is-ancestor', git(advance, 'rev-parse', 'HEAD'), result.entries[0].integrated), '');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
test('partial ambiguous second publication retains per-effect fence, never duplicates first or retries attempted second', async () => {
  const f = await fixture(); try {
    for (const member of ['app', 'lib']) { await f.call('implementer', 'write', { member, path: 'value', text: 'candidate' }); await f.call('implementer', 'git-commit', { member, message: 'candidate' }); }
    await f.submit(); await f.mechanics.operation('check'); f.mechanics.state.approved = f.mechanics.state.candidate; f.block();
    await assert.rejects(f.mechanics.operation('deliver'), /uncertain/);
    await assert.rejects(f.mechanics.operation('deliver'), /uncertain/);
    const delivery = (await f.authority.records.read(f.execution))!.value.receipt.result!.delivery as any;
    assert.equal(delivery.state, 'partial'); assert.deepEqual(delivery.entries.map((entry: any) => entry.state), ['delivered', 'attempted']); assert.deepEqual(f.pushes, ['app', 'lib']);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
