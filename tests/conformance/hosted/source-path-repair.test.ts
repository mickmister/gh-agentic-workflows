import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,rm,symlink} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import { files, readable } from "../../../packages/workflow-runtime/src/source-files.ts";

test("source examples are readable, writable and discoverable without admitting private paths", async()=>{
  const root=await mkdtemp(join(tmpdir(),"source-example-"));

  try{
    await mkdir(join(root,"ui"));
    await files(root,{operation:"write",path:"ui/.env.example",content:"EXPO_PUBLIC_MOCK_AI=true\n"},true);
    assert.match(((await files(root,{operation:"read",path:"ui/.env.example"},false)) as any).text,/MOCK_AI/);
    assert(((await files(root,{operation:"list",path:"ui"},false)) as any[]).some(e=>e.name===".env.example"));

    for(const path of ["ui/.env","ui/.env.local","ui/.env.example.local","ui/node_modules/a","ui/.env.example/config"]){
      assert.throws(()=>readable(root,path),/Private\/generated path not exposed/);
      await assert.rejects(files(root,{operation:"write",path,content:"private"},true));
    }

    for(const path of ["../outside","ui/.git/config","/absolute"])
      assert.throws(()=>readable(root,path),/Invalid workspace-relative path/);
    await symlink(tmpdir(),join(root,"escape"));
    assert.throws(()=>readable(root,"escape/.env.example"),/Symlink escapes workspace/);
  }finally{await rm(root,{recursive:true,force:true});}
});
