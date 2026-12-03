import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {finalizeCommandDiagnostics} from './command-diagnostics.ts';
import {command} from './source.ts';
test('nonzero command automatically finalizes bounded data without worker credentials and keeps verdict separate',async()=>{
 const root=await mkdtemp(join(process.env.HOME!,'command-diag-'));const retained:any[]=[];
 try {
  await mkdir(join(root,'.command-diagnostics'));
  const body=Buffer.from('private browser witness');const sha256=createHash('sha256').update(body).digest('hex');
  await writeFile(join(root,'.command-diagnostics/trace.zip'),body);
  const entry={path:'.command-diagnostics/trace.zip',sha256,size:body.length,test:'case-1',retry:2};
  const manifest=(files:any[])=>writeFile(join(root,'.command-diagnostics/manifest.json'),JSON.stringify({schemaVersion:1,finalized:true,files}));
  await manifest([entry]);
  const signal=new AbortController().signal;
  const result=await command(root,join(root,'home'),[process.execPath,'-e',`if(process.env.S3_CACHE_SECRET_ACCESS_KEY) process.exit(99); process.exit(7)`],10,{finalizeDiagnostics:({commandId})=>finalizeCommandDiagnostics(root,{commandId,sessionId:'trusted-session',cycle:3,source:'a'.repeat(40),category:'verification'},async(key,value)=>{retained.push({key,value});},signal)});
  assert.equal(result.exitCode,7);assert.equal((result.diagnostics as any).status,'uploaded');assert.equal(retained.length,1);
  assert.equal(retained[0].value.commandId,result.commandId);assert.equal(retained[0].value.sessionId,'trusted-session');assert.equal(retained[0].value.retry,2);
  const finalize=()=>finalizeCommandDiagnostics(root,{commandId:'actual',sessionId:'s',cycle:1,source:'a'.repeat(40),category:'test'},async()=>{throw Error('upload unavailable');},signal);
  assert.equal((await finalize()).status,'failed');assert.equal(result.exitCode,7);
  for(const invalid of [[{...entry,path:'../secret'}],[{...entry,size:9000000}],[{...entry,sha256:'0'.repeat(64)}],Array(65).fill(entry)]) {
    await manifest(invalid);assert.equal((await finalize()).status,'failed');
  }
  await symlink(join(root,'.command-diagnostics/trace.zip'),join(root,'.command-diagnostics/link.zip'));
  await manifest([{...entry,path:'.command-diagnostics/link.zip'}]);assert.equal((await finalize()).status,'failed');
  const abort=new AbortController();abort.abort();
  assert.equal((await finalizeCommandDiagnostics(root,{commandId:'actual',sessionId:'s',cycle:1,source:'a'.repeat(40),category:'test'},async()=>{},abort.signal)).status,'cancelled');
 } finally {await rm(root,{recursive:true,force:true});}
});
