import { mkdir, readdir, lstat, readFile, writeFile } from 'node:fs/promises';
import { join, dirname, resolve, relative, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { loadSkills } from '@earendil-works/pi-coding-agent';
import { z } from 'zod';
import { path as resourcePath } from '../../workflow-tools/src/contracts.ts';
import type { Resource } from '../../workflow-tools/src/agent-invocation.ts';
import { evidenceWindow } from './retained-command.ts';

export const deploymentSkillsPath = 'agent-workflows/skills.json';
const selection = z.strictObject({ include: z.array(resourcePath).default([]), sets: z.array(z.string()).default([]), exclude: z.array(z.string()).default([]), override: z.record(z.string(), resourcePath).default({}) });
export const deploymentSkills = z.strictObject({ version: z.literal(1), repositoryDiscovery: z.boolean().default(true), global: selection.default({ include: [], sets: [], exclude: [], override: {} }), sets: z.record(z.string(), z.array(resourcePath)).default({}), roles: z.record(z.string(), selection).default({}) });
const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
type Package = { origin: string; entry: string; files: Map<string, Buffer> };
/** Assigned roots are host-owned; deployment resources are exact admitted blobs.
 * No settings, HOME, ancestor walk, executable skill loader, or worker-chosen roots. */
export function workerSkillResolver(options: { roots: { id: string; directory: string }[]; resources: Map<string, Resource>; explicit?: string[] }) {
  const config = deploymentSkills.parse(JSON.parse(options.resources.get(deploymentSkillsPath)?.text ?? '{"version":1}'));
  async function repositoryPackages() {
    const packages: Package[] = [];
    async function files(root: string, directory: string, result: Map<string, Buffer>) {
      for (const entry of (await readdir(directory)).sort()) {
        const target = join(directory, entry), stat = await lstat(target);
        if (stat.isSymbolicLink() || !stat.isDirectory() && !stat.isFile()) throw Error('Unsafe skill resource: ' + target);
        if (stat.isDirectory()) await files(root, target, result); else result.set(relative(root, target), await readFile(target));
      }
    }
    async function scan(root: string, directory: string, id: string) {
      const stat = await lstat(directory).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
      if (!stat) return;
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Unsafe skill directory');
      // Validate the tree before Pi can follow links. Use Pi's own discovery,
      // including root Markdown, nested SKILL.md, and ignore rules.
      const content = new Map<string, Buffer>(); await files(directory, directory, content);
      const loaded = loadSkills({ cwd: directory, agentDir: directory, skillPaths: [directory], includeDefaults: false });
      for (const skill of loaded.skills) {
        const base = dirname(skill.filePath), retained = new Map<string, Buffer>();
        for (const [path, bytes] of content) {
          const local = relative(base, join(directory, path));
          if (local !== '..' && !local.startsWith('../') && !isAbsolute(local)) retained.set(local, bytes);
        }
        packages.push({ origin: `repository:${id}:${relative(root, skill.filePath.endsWith('/SKILL.md') ? base : skill.filePath)}`, entry: relative(base, skill.filePath), files: retained });
      }
    }
    if (config.repositoryDiscovery) for (const root of options.roots) {
      // Check every component of each fixed relative discovery root.
      for (const base of ['.agents', '.pi']) {
        const info = await lstat(join(root.directory, base)).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
        if (info?.isSymbolicLink()) throw Error('Unsafe repository resource root');
        await scan(root.directory, join(root.directory, base, 'skills'), root.id);
      }
    }
    return packages;
  }
  function deployed(entry: string): Package {
    if (!(entry === 'SKILL.md' || entry.endsWith('/SKILL.md')) || !options.resources.has(entry)) throw Error('Skill outside admitted deployment closure: ' + entry);
    const base = dirname(entry), files = new Map<string, Buffer>();
    for (const [path, value] of options.resources) if (base === '.' || path.startsWith(base + '/')) files.set(relative(base, path), Buffer.from(value.text));
    return { origin: `deployment:${entry}`, entry: 'SKILL.md', files };
  }
  return async (role: string, directory: string) => {
    const global = config.global, selected = config.roles[role];
    const include = (s: typeof global | undefined) => s ? [...s.sets.flatMap(set => { if (!config.sets[set]) throw Error('Unknown skill set: ' + set); return config.sets[set]; }), ...s.include] : [];
    const packages = [...await repositoryPackages(), ...include(global).map(deployed), ...include(selected).map(deployed), ...(options.explicit ?? []).map(deployed)];
    const overrides = { ...global.override, ...selected?.override };
    packages.push(...Object.values(overrides).map(deployed));
    const exclude = new Set([...global.exclude, ...selected?.exclude ?? []]);
    const effective = new Map<string, { name: string; path: string; origin: string; identities: { path: string; sha256: string }[] }>();
    const decisions: { name: string; origin: string; decision: string }[] = [];
    const allowed = new Map<string, Buffer>();
    const seen = new Set<string>();
    await mkdir(directory, { recursive: true, mode: 0o700 });
    for (const pkg of packages) {
      if (seen.has(pkg.origin)) continue; seen.add(pkg.origin);
      const base = join(directory, hash(pkg.origin));
      const identities = [];
      for (const [path, bytes] of pkg.files) {
        const target = join(base, path); await mkdir(dirname(target), { recursive: true, mode: 0o700 }); await writeFile(target, bytes, { mode: 0o600 });
        identities.push({ path, sha256: hash(bytes) });
      }
      // Native Pi parsing/metadata validation, not an alternative skill parser.
      const loaded = loadSkills({ cwd: directory, agentDir: directory, skillPaths: [join(base, pkg.entry)], includeDefaults: false });
      if (loaded.skills.length !== 1) throw Error('Invalid skill: ' + pkg.origin + ': ' + JSON.stringify(loaded.diagnostics));
      const skill = loaded.skills[0], override = overrides[skill.name];
      if (exclude.has(skill.name) || override && pkg.origin !== `deployment:${override}`) { decisions.push({ name: skill.name, origin: pkg.origin, decision: 'excluded' }); continue; }
      const previous = effective.get(skill.name);
      if (previous) {
        if (JSON.stringify(previous.identities) !== JSON.stringify(identities)) throw Error('Conflicting skill name requires explicit override/exclusion: ' + skill.name);
        decisions.push({ name: skill.name, origin: pkg.origin, decision: 'identical-duplicate' }); continue;
      }
      effective.set(skill.name, { name: skill.name, path: skill.filePath, origin: pkg.origin, identities });
      for (const [path, bytes] of pkg.files) allowed.set(join(base, path), bytes);
    }
    for (const name of Object.keys(overrides)) if (!effective.has(name) && !exclude.has(name)) throw Error('Skill override name mismatch: ' + name);
    const manifest = { role, config: options.resources.has(deploymentSkillsPath) ? { path: deploymentSkillsPath, sha256: hash(options.resources.get(deploymentSkillsPath)!.text) } : null, skills: [...effective.values()], decisions };
    await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest), { mode: 0o600 });
    return { manifest, paths: manifest.skills.map(skill => skill.path), read(args: { path: string; base?: string; offset?: unknown; length?: unknown }) {
      const target = isAbsolute(args.path) ? resolve(args.path) : resolve(args.base ?? directory, args.path);
      const bytes = allowed.get(target); if (!bytes) throw Error('Resource outside effective retained skills');
      return { ...evidenceWindow(bytes.toString('utf8'), args), sha256: hash(bytes) };
    } };
  };
}
export type WorkerSkills = Awaited<ReturnType<ReturnType<typeof workerSkillResolver>>>;
