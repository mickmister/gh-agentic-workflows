import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { loadSkills, DefaultResourceLoader, SettingsManager } from '@earendil-works/pi-coding-agent';
import { workerSkillResolver, deploymentSkillsPath } from '../src/worker-skills.ts';
import { workerDispatcher } from '../src/worker-operations.ts';
import { piAgentTurnHost } from '../src/agent-invocation.ts';
import { readLaunchConfig } from '../src/launch-config.ts';
import type { Resource } from '../../workflow-tools/src/agent-invocation.ts';
import type { SealedResult } from '../../workflow-tools/src/agent-result.ts';
import { request } from 'node:http';

const pin = { repository: 'owner/repo', commit: 'a'.repeat(40), path: 'policy.json' };
const skill = (name: string, text = name) => `---\nname: ${name}\ndescription: Use ${name} for this test task.\n---\n${text}\nRead references/details.md relative to this directory.\n`;

function resources(config: unknown) {
  const map = new Map<string, Resource>();
  const add = (path: string, text: string) => map.set(path, { pin: { ...pin, path }, text });

  add(deploymentSkillsPath, JSON.stringify(config));

  for (const name of ['global', 'shared', 'reviewer', 'replacement']) { add(`skills/${name}/SKILL.md`, skill(name === 'replacement' ? 'repo' : name)); add(`skills/${name}/references/details.md`, name + ' details'); }

  return map;
}

async function repository(root: string, name: string, content = skill(name)) {
  const directory = join(root, '.agents/skills', name);

  await mkdir(join(directory, 'references'), { recursive: true });
  await writeFile(join(directory, 'SKILL.md'), content); await writeFile(join(directory, 'references/details.md'), name + ' detail');
}

test('native Pi resolution: defaults, deployment global/role/shared sets, exclusions, overrides, duplicate conflicts, relative resources and no ambient leakage', async () => {
  const root = await mkdtemp(join(tmpdir(), 'worker-skills-')), repo = join(root, 'repo'), sibling = join(root, 'sibling');

  await repository(repo, 'repo'); await repository(sibling, 'leak');
  const map = resources({ version: 1, global: { include: ['skills/global/SKILL.md'] }, sets: { common: ['skills/shared/SKILL.md'] }, roles: { reviewer: { sets: ['common'], include: ['skills/reviewer/SKILL.md'], override: { repo: 'skills/replacement/SKILL.md' } }, implementer: { sets: ['common'], exclude: ['global'] } } });
  const resolver = workerSkillResolver({ roots: [{ id: 'product', directory: repo }], resources: map });
  const reviewer = await resolver('reviewer', join(root, 'evidence-reviewer'));

  assert.deepEqual(reviewer.manifest.skills.map(s => s.name).sort(), ['global', 'repo', 'reviewer', 'shared']);
  assert.equal(reviewer.manifest.skills.find(s => s.name === 'repo')!.origin, 'deployment:skills/replacement/SKILL.md');
  const selected = reviewer.manifest.skills.find(s => s.name === 'shared')!;

  assert.equal(reviewer.read({ path: 'references/details.md', base: join(selected.path, '..') }).text, 'shared details');
  assert.throws(() => reviewer.read({ path: join(sibling, '.agents/skills/leak/SKILL.md') }), /outside/);
  assert.throws(() => reviewer.read({ path: '../../sibling/.agents/skills/leak/SKILL.md', base: join(selected.path, '..') }), /outside/);
  assert(reviewer.manifest.skills.every(s => s.identities.every(file => /^[a-f0-9]{64}$/.test(file.sha256))));
  const implementer = await resolver('implementer', join(root, 'evidence-implementer'));

  assert.deepEqual(implementer.manifest.skills.map(s => s.name).sort(), ['repo', 'shared']);
  await repository(join(root, 'second'), 'repo');
  const identical = await workerSkillResolver({ roots: [{ id: 'one', directory: repo }, { id: 'two', directory: join(root, 'second') }], resources: new Map() })('reader', join(root, 'duplicate'));

  assert.equal(identical.manifest.skills.length, 1); assert.equal(identical.manifest.decisions[0].decision, 'identical-duplicate');
  await repository(join(root, 'second'), 'repo', skill('repo', 'changed'));
  await assert.rejects(workerSkillResolver({ roots: [{ id: 'one', directory: repo }, { id: 'two', directory: join(root, 'second') }], resources: new Map() })('reader', join(root, 'conflict')), /Conflicting skill/);
  const reader = await workerSkillResolver({ roots: [], resources: map })('reader', join(root, 'reader'));

  assert.deepEqual(reader.manifest.skills.map(s => s.name), ['global']);
  // Actual pinned loader, same noSkills + explicit skill paths as pi-launch.
  const loader = new DefaultResourceLoader({ cwd: sibling, agentDir: join(root, 'machine'), settingsManager: SettingsManager.inMemory(), noExtensions: true, noSkills: true, noPromptTemplates: true, noContextFiles: true, additionalSkillPaths: reviewer.paths });

  await loader.reload();
  assert.deepEqual(loader.getSkills().skills.map(s => s.name).sort(), ['global', 'repo', 'reviewer', 'shared']);
  assert(!loader.getSkills().skills.some(s => s.name === 'leak'));
  await symlink(sibling, join(repo, '.agents/skills/unsafe'));
  await assert.rejects(resolver('implementer', join(root, 'unsafe')), /Unsafe/);
});

test('default root Markdown and nested packages match pinned Pi discovery with retained relative resources', async () => {
  const root=await mkdtemp(join(tmpdir(),'root-markdown-')), repo=join(root,'repo');

  for(const base of ['.pi/skills','.agents/skills']) {
    const directory=join(repo,base);

    await mkdir(join(directory,'references'),{recursive:true});
    await writeFile(join(directory,'root.md'),skill(base.startsWith('.pi')?'pi-root':'agents-root'));
    await writeFile(join(directory,'notes.md'),'Not a skill: no frontmatter');
    await writeFile(join(directory,'references/details.md'),'retained relative support');
    await mkdir(join(directory,'nested/package'),{recursive:true});
    await writeFile(join(directory,'nested/package/SKILL.md'),skill(base.startsWith('.pi')?'pi-nested':'agents-nested'));
  }

  const native=['.pi/skills','.agents/skills'].flatMap(base=>loadSkills({cwd:root,agentDir:root,skillPaths:[join(repo,base)],includeDefaults:false}).skills).map(s=>s.name).sort();
  const resolved=await workerSkillResolver({roots:[{id:'app',directory:repo}],resources:new Map()})('reviewer',join(root,'retained'));

  assert.deepEqual(resolved.manifest.skills.map(s=>s.name).sort(),native);
  assert.deepEqual(native,['agents-nested','agents-root','pi-nested','pi-root']);

  for(const selected of resolved.manifest.skills.filter(s=>s.name.endsWith('-root'))) {
    assert.equal(resolved.read({path:'references/details.md',base:join(selected.path,'..')}).text,'retained relative support');
    assert.throws(()=>resolved.read({path:join(repo,'.pi/skills/references/details.md')}),/outside/);
  }

  const disabled=await workerSkillResolver({roots:[{id:'app',directory:repo}],resources:resources({version:1,roles:{reviewer:{exclude:['pi-root','agents-nested']}}})})('reviewer',join(root,'excluded'));

  assert.deepEqual(disabled.manifest.skills.map(s=>s.name).sort(),['agents-root','pi-nested']);
});

test('shared catalog adapter validates before mechanics; no-source discovery and reviewer writes denied', async () => {
  let calls = 0;
  const mechanics = { async call(call: any) { calls++;

      return call; } };
  const reviewer = workerDispatcher(['list', 'read', 'git-log'], mechanics, true);
  const signal = new AbortController().signal;
  const focused = await reviewer.call({ name: 'source_read', callId: 'read', args: { member: 'app', path: 'file' } }, signal);
  const compatible = await reviewer.call({ name: 'workspace_operation', callId: 'read', args: { area: 'source', operation: 'read', args: { member: 'app', path: 'file' } } }, signal);

  assert.deepEqual(focused, compatible); assert.equal(calls, 2);
  for (const args of [{ path: 'file' }, { member: 'app', path: '../outside' }, { member: 'app', path: 'file', offset: '0' }, { member: 'app', path: 'file', unknown: true }]) await assert.rejects(reviewer.call({ name: 'source_read', callId: 'bad', args }, signal));
  await assert.rejects(reviewer.call({ name: 'source_write', callId: 'denied', args: { member: 'app', path: 'file', text: 'no' } }, signal), /denied/);
  assert.equal(calls, 2);
  const reader = workerDispatcher([], mechanics);

  assert.deepEqual(await reader.call({ name: 'workspace_operation', callId: 'help', args: { area: 'help' } }, signal), await reader.call({ name: 'worker_discover', callId: 'discover', args: {} }, signal));
  const canceled = AbortSignal.abort();

  await assert.rejects(reviewer.call({ name: 'source_list', callId: 'canceled', args: { member: 'app' } }, canceled)); assert.equal(calls, 2);
});

test('production worker host + actual pinned extension registration/dispatch, progressive skills, seal fencing, fresh resumed invocation', async t => {
  const environment = { ...process.env };

  t.after(() => { process.env = environment; });
  // The subprocess seam never calls inference. Keep this fixture independent of
  // the operator's credentials, including in a fresh credential-free CI job.
  Object.assign(process.env, { INFERENCE_BASE_URL: 'http://127.0.0.1:9/v1', INFERENCE_API_KEY: 'fixture-only' });
  delete process.env.CF_ACCESS_CLIENT_ID;
  delete process.env.CF_ACCESS_CLIENT_SECRET;
  const root = await mkdtemp(join(tmpdir(), 'worker-host-')), repo = join(root, 'repo');

  await repository(repo, 'repo');
  const resolver = workerSkillResolver({ roots: [{ id: 'app', directory: repo }], resources: new Map() });
  let sealed: SealedResult | undefined, effects = 0, turn = 0;
  const host = piAgentTurnHost({ root: join(root, 'native'), outputBytes: Infinity, resource: async () => { throw Error('unused'); }, skills: (policy, directory) => resolver(JSON.parse(policy!.text).role, directory),
    async tools() { return workerDispatcher(['read'], { async call() { effects++;

          return 'source content'; } }, true); },
    async process(args, options) {
      turn++;
      const launch = await readLaunchConfig(options.env.WORKFLOW_LAUNCH_CONFIG!);

      assert.equal(launch.skills.length, 1);
      const loader = new DefaultResourceLoader({ cwd: options.cwd, agentDir: join(options.cwd!, 'pi'), settingsManager: SettingsManager.inMemory(), noExtensions: true, additionalExtensionPaths: [launch.extension], noSkills: true, additionalSkillPaths: launch.skills, noContextFiles: true, noPromptTemplates: true });
      const previous = { ...process.env };

      try {
        Object.assign(process.env, options.env);
        await loader.reload();
        const extensions = loader.getExtensions();

        assert.deepEqual(extensions.errors, []);
        const tools = [...extensions.extensions[0].tools.values()];
        const names = tools.map(tool => tool.definition.name);

        assert(names.includes('source_read')); assert(!names.includes('source_write')); assert(!names.some(n => n.includes('delegate')));

        const call = async (name: string, args: any) => {
          const tool = tools.find(t => t.definition.name === name)!;
          const result = await tool.definition.execute('call', args, options.signal, undefined, {} as never);

          return JSON.parse((result.content[0] as any).text);
        };

        const discovery = await call('worker_discover', {});

        assert.equal(discovery.value.skills.skills[0].name, 'repo');
        assert.deepEqual(await call('workspace_operation', { area: 'help' }), discovery);
        const skill = await call('read', { path: launch.skills[0] });

        assert.match(skill.value.text, /Read references/);
        const relative = await call('read', { path: 'references/details.md', base: join(launch.skills[0], '..') });

        assert.equal(relative.value.text, 'repo detail');
        const direct = (name: string, args: any) => new Promise<any>((ok, fail) => {
          const req = request({ socketPath: options.env.WORKFLOW_TOOL_SOCKET, path: '/tool', method: 'POST', headers: { authorization: `Bearer ${options.env.WORKFLOW_TOOL_TOKEN}` } }, res => { let text = '';

            res.on('data', b => text += b); res.on('end', () => ok(JSON.parse(text))); });

          req.on('error', fail); req.end(JSON.stringify({ name, args, callId: 'raw' }));
        });

        assert((await direct('source_read', { member: 'app', path: 'file', extra: true })).error); assert.equal(effects, turn - 1);
        assert((await direct('source_write', { member: 'app', path: 'file', text: 'no' })).error);
        assert.equal((await call('source_read', { member: 'app', path: 'file' })).value, 'source content');
        assert((await call('agent_result_submit', { key: 'primary', payload: { summary: 'done' } })).value.receipt);
        assert((await call('source_read', { member: 'app', path: 'file' })).error);
        const file = args[args.indexOf('--session') + 1];
        const prefix = turn === 1 ? JSON.stringify({ type: 'session', version: 3, id: '00000000-0000-4000-8000-000000000000', timestamp: new Date().toISOString(), cwd: options.cwd }) + '\n' : await readFile(file, 'utf8');

        await writeFile(file, prefix + JSON.stringify({ type: 'message', id: 'user-' + turn, message: { role: 'user', content: [{ type: 'text', text: 'task' }] } }) + '\n' + JSON.stringify({ type: 'message', id: 'assistant-' + turn, message: { role: 'assistant', content: [{ type: 'text', text: 'done' }], model: 'fixture', stopReason: 'stop', usage: { input: 1, output: 1 } } }) + '\n');

        return { stdout: '', stderr: '' } as never;
      } finally { process.env = previous; }
    } });
  const input = { origin: 'b'.repeat(64), prompt: { pin, text: 'task' }, policy: { pin, text: '{"role":"reviewer","allowed":["read"]}' }, model: 'fixture', deadline: Date.now() + 60000, signal: new AbortController().signal, authorize: async () => {}, submission: { binding: { invocation: 'c'.repeat(64), session: 'b'.repeat(64), occurrence: 'test', contextDigest: 'd'.repeat(64), schemaDigest: 'e'.repeat(64) }, async read() { return sealed; }, async write(value: SealedResult) { sealed = value; } } };

  await host.preflight!({ harness: 'pi', policy: input.policy, deadline: input.deadline });
  const first = await host.run(input);

  assert.equal(first.validation, 'not-requested'); assert.equal(effects, 1);
  sealed = undefined;
  const next = await host.run({ ...input, prior: first.prefix, nativeId: first.nativeId, submission: { ...input.submission, binding: { ...input.submission.binding, invocation: 'f'.repeat(64) } } });

  assert.equal(next.nativeId, first.nativeId); assert.equal(effects, 2);
  assert.equal(JSON.parse(await readFile(join(root, 'native', input.origin, 'skills', input.submission.binding.invocation, 'manifest.json'), 'utf8')).skills[0].origin, 'repository:app:.agents/skills/repo');
  assert.equal(fileURLToPath(new URL('../src/agent-tool-extension.ts', import.meta.url)).endsWith('agent-tool-extension.ts'), true);
});
