import {assert} from './core.ts';
import {pin, type Request, type Source} from './workflow-contract.ts';
/** Frozen vectors are installation authority, never inferred from workflow inputs. */
export function assertSourceAgreement(request: Request) {
  if (!request.runtime && !request.sources.length) return; // legacy native callers
  const sources=request.sources;
  function walk(value: any): void {
    if (!value || typeof value!=='object') return;
    if (!Array.isArray(value) && 'repository' in value && 'commit' in value && 'member' in value) {
      const source=sources.find(s=>s.member===value.member);
      assert(source && source.repository===value.repository && source.commit===value.commit,'Workflow input source disagrees with admitted provenance');
    }
    for(const child of Object.values(value)) walk(child);
  }
  walk(request.inputs);
  const assignment=request.inputs.assignment as any;
  if(assignment?.member) {
    const selected=sources.find(s=>s.member===assignment.member);
    assert(selected && (!assignment.baseCommit || assignment.baseCommit===selected.commit),'Workflow assignment source disagrees with admitted provenance');
  }
}
export function frozenMembers<T extends {path:string;repository:string;branch:string}>(declared:T[], sources:Source[]) {
  const names=new Set<string>();
  for(const source of sources) {
    const {base,...identity}=source; pin(identity);
    assert(!names.has(source.member),'Duplicate frozen source member'); names.add(source.member);
  }
  assert(sources.length===declared.length && declared.every(m=>sources.some(s=>s.member===m.path && s.repository===m.repository)),'Frozen workspace membership mismatch');
  return declared.map(member=>({...member,commit:sources.find(s=>s.member===member.path)!.commit}));
}
