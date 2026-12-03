import { createHash } from 'node:crypto';
import { assert } from './core.ts';
import { executionBudgetSeconds } from './execution-policy.ts';
export const engine = { name: 'spec-kit', commit: '980b3d027f4bd7958c35f97f618d854b41320e3f', piVersion: '1.5.2' } as const;
export function object(v: any, keys: string[], required = keys): void {
  assert(v && typeof v === 'object' && !Array.isArray(v), 'Expected object');
  assert(Object.keys(v).every(k => keys.includes(k)) && required.every(k => Object.hasOwn(v, k)), 'Unknown or missing field');
}
export function text(v: any): asserts v is string { assert(typeof v === 'string' && v.length > 0 && v.length <= 4096 && !/[\x00-\x1f]/.test(v), 'Invalid text'); }
export function path(v: any): asserts v is string { text(v); assert(/^[\w./-]+$/.test(v) && !v.startsWith('/') && !v.split('/').some(p => p === '..' || p === '.' || !p), 'Invalid relative path'); }
export function pin(v: any, workflow = false) {
  object(v, workflow ? ['repository', 'commit', 'path'] : ['repository', 'commit', 'member']);
  text(v.repository); text(v.commit);
  assert(/^[\w.-]+\/[\w.-]+$/.test(v.repository) && /^[a-f0-9]{40}$/.test(v.commit), 'Expected exact Git identity');
  if (workflow) path(v.path); else { text(v.member); assert(/^[a-zA-Z0-9][\w.-]{0,159}$/.test(v.member), 'Invalid member alias'); }
}
export type Source = { repository: string; commit: string; member: string; base?: string; checkout?: string };
export type Request = { schemaVersion: 1; requestId: string; mode: 'workflow'; workflow: { repository: string; commit: string; path: string }; inputs: Record<string, unknown>; workspace: { handle: string; ref: string }; sources: Source[]; runtime?: {repository: string; commit: string; path: string}; policy: { capabilities: string[]; timeoutSeconds: number }; nixRecipeId?: string };
export function validateRequest(v: any): Request {
  object(v, ['schemaVersion','requestId','mode','workflow','inputs','workspace','sources','policy','nixRecipeId','runtime'], ['schemaVersion','requestId','mode','workflow','inputs','workspace','sources','policy']);
  assert(v.schemaVersion === 1 && v.mode === 'workflow', 'Only schemaVersion 1 explicit workflow mode is implemented; task selection is unsupported');
  text(v.requestId); pin(v.workflow, true); if (v.runtime) pin(v.runtime, true);
  assert(v.inputs && typeof v.inputs === 'object' && !Array.isArray(v.inputs) && Buffer.byteLength(JSON.stringify(v.inputs)) <= 64000, 'Invalid inputs');
  object(v.workspace, ['handle','ref']); text(v.workspace.handle); text(v.workspace.ref);
  assert(Array.isArray(v.sources) && v.sources.length <= 16, 'Invalid sources'); v.sources.forEach((s: any) => {
    object(s,['repository','commit','member','base','checkout'],['repository','commit','member']);
    const {base,checkout,...identity}=s; pin(identity); if(checkout!==undefined) path(checkout);
    assert(base===undefined || typeof base==='string' && /^[a-f0-9]{40}$/.test(base),'Invalid source base');
  });
  assert(new Set(v.sources.map((s: any) => s.member)).size === v.sources.length, 'Duplicate member');
  object(v.policy, ['capabilities','timeoutSeconds']);
  assert(Array.isArray(v.policy.capabilities) && v.policy.capabilities.every((c: any) => (c === 'execute-tests' || c === 'pi-text' || c === 'pi-native')) && new Set(v.policy.capabilities).size === v.policy.capabilities.length, 'Unsupported capability');
  assert(Number.isInteger(v.policy.timeoutSeconds) && v.policy.timeoutSeconds >= 1 && v.policy.timeoutSeconds <= executionBudgetSeconds, 'Invalid timeout');
  assert(v.nixRecipeId === undefined, 'nixRecipeId resolution is unsupported (not a cache miss)');
  return v;
}
export function canonical(v: any): string {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  return JSON.stringify(v);
}
export const digest = (v: any) => createHash('sha256').update(canonical(v)).digest('hex');
