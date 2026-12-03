import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {frozenMembers} from './workflow-provenance.ts';
import {materialize,localGit} from './workspace.ts';

test('maintained materializer uses complete admitted pins including unchanged dependencies, not moved branches',()=>{
  const root=mkdtempSync(join(process.env.HOME!,'frozen-execution-'));
  const git=(directory:string,args:string[])=>execFileSync('git',args,{cwd:directory,encoding:'utf8'}).trim();
  try {
    git(root,['init','--quiet','--initial-branch=main']);
    writeFileSync(join(root,'source.txt'),'admitted');git(root,['add','.']);
    const commit=()=>git(root,['-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','--quiet','-m','Fixture']);
    commit();const pinned=git(root,['rev-parse','HEAD']);
    writeFileSync(join(root,'source.txt'),'branch moved');git(root,['add','.']);commit();
    const declared=[{path:'code',repository:'owner/code',branch:'refs/heads/main'},{path:'dependency',repository:'owner/dependency',branch:'refs/heads/main'}];
    const sources=declared.map(m=>({member:m.path,repository:m.repository,commit:pinned}));
    const members=materialize(join(root,'checkout'),declared,frozenMembers(declared,sources),(directory,args)=>{
      if(args[0]==='fetch')return git(directory,['fetch','--quiet','--no-tags',root,args.at(-1)!]);
      return git(directory,args);
    });
    assert(members.every(m=>m.commit===pinned));
    for(const member of members)assert.equal(localGit(join(root,'checkout',member.path),['show','HEAD:source.txt']),'admitted');
    assert.throws(()=>frozenMembers(declared,sources.slice(0,1)),/membership/);
    assert.throws(()=>frozenMembers(declared,[sources[0],{...sources[1],repository:'other/dependency'}]),/membership/);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('aliases map explicitly to authorized dotted/nested checkouts and retain fetched dependency bases',()=>{
  const root=mkdtempSync(join(process.env.HOME!,'alias-base-'));
  const git=(directory:string,args:string[])=>execFileSync('git',args,{cwd:directory,encoding:'utf8'}).trim();
  try {
    git(root,['init','--quiet','--initial-branch=main']);
    const commit=()=>git(root,['-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','--quiet','-am','Fixture']);
    writeFileSync(join(root,'file'),'base');git(root,['add','.']);commit();const base=git(root,['rev-parse','HEAD']);
    writeFileSync(join(root,'file'),'head');commit();const head=git(root,['rev-parse','HEAD']);
    const declared=[{path:'apps/code.v1',repository:'owner/code',branch:'refs/heads/main'},{path:'deps/lib.v2',repository:'owner/lib',branch:'refs/heads/main'}];
    const sources=declared.map((m,i)=>({member:i?'lib':'code',checkout:m.path,repository:m.repository,commit:head,base}));
    const frozen=frozenMembers(declared,sources);assert(frozen.every(m=>m.base===base));
    const fetched:string[]=[];
    const members=materialize(join(root,'checkout'),declared,frozen,(directory,args)=>{
      if(args[0]==='fetch'){fetched.push(args.at(-1)!);return git(directory,['fetch','--quiet','--no-tags',root,args.at(-1)!]);}
      return git(directory,args);
    });
    assert.deepEqual(fetched,[head,base,head,base]);
    for(const member of members){assert.equal(member.base,base);assert.equal(localGit(join(root,'checkout',member.path),['show',`${base}:file`]),'base');}
    assert.throws(()=>frozenMembers(declared,sources.map(s=>({...s,checkout:'../escape'}))),/path/i);
    assert.throws(()=>frozenMembers(declared,sources.map(s=>({...s,checkout:undefined}))),/membership/);
  } finally {rmSync(root,{recursive:true,force:true});}
});
