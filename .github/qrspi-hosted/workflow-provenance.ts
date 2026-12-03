import {assert} from './core.ts';
import {pin, path, type Request, type Source} from './workflow-contract.ts';
/** Frozen vectors are installation authority, never inferred from workflow inputs. */
export function assertSourceAgreement(request: Request) {
  if (!request.runtime && !request.sources.length) return;
  const sources=request.sources;
  const assignment=request.inputs.assignment as any;
  const selected=sources.find(s=>s.member===assignment?.member);
  function walk(value: any, comparison=false): void {
    if (!value || typeof value!=='object') return;
    if (!Array.isArray(value) && 'repository' in value && 'commit' in value && 'member' in value) {
      const source=sources.find(s=>s.member===value.member);
      assert(source && source.repository===value.repository && (comparison ? source.base : source.commit)===value.commit,
        'Workflow input source/base disagrees with admitted provenance');
      if ('base' in value) assert(source.base===value.base,'Workflow input base disagrees with admitted provenance');
    }
    for(const [key,child] of Object.entries(value)) {
      if(key==='baseCommit' && value===request.inputs) assert(selected && selected.base===child,'Workflow input baseCommit disagrees with admitted provenance');
      else walk(child,key==='base');
    }
  }
  walk(request.inputs);
  if(assignment?.member) assert(selected && (!assignment.baseCommit || assignment.baseCommit===selected.commit),
    'Workflow assignment source disagrees with admitted provenance');
}
export function frozenMembers<T extends {path:string;repository:string;branch:string}>(declared:T[], sources:Source[]) {
  const names=new Set<string>(), checkouts=new Set<string>();
  for(const source of sources) {
    const {base,checkout,...identity}=source; pin(identity);
    const target=checkout ?? source.member; path(target);
    assert(!names.has(source.member) && !checkouts.has(target),'Duplicate frozen source member');
    names.add(source.member); checkouts.add(target);
  }
  assert(sources.length===declared.length && declared.every(m=>sources.some(s=>(s.checkout ?? s.member)===m.path && s.repository===m.repository)),
    'Frozen workspace membership mismatch');
  return declared.map(member=>{
    const source=sources.find(s=>(s.checkout ?? s.member)===member.path)!;
    return {...member,commit:source.commit,...(source.base ? {base:source.base} : {})};
  });
}
