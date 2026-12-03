import {open, lstat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {within} from './workspace.ts';
import {assert} from './core.ts';
export type DiagnosticIdentity = {commandId:string; sessionId:string; cycle:number; source:string; category:string};
export type DiagnosticUpload = (key:string, value:unknown, signal:AbortSignal)=>Promise<unknown>;
/** Finalized worker manifest contains ONLY data identities. Host command/session/source wins.
 * Cooperative shell boundary, not hostile-code isolation. No worker credentials or URLs.
 */
export async function finalizeCommandDiagnostics(root:string, identity:DiagnosticIdentity, upload:DiagnosticUpload, signal:AbortSignal) {
  const receipts:unknown[]=[];
  const bounded=AbortSignal.any([signal,AbortSignal.timeout(30000)]);
  try {
    bounded.throwIfAborted();
    const manifestPath=within(root,'.command-diagnostics/manifest.json');
    const text=await readBounded(manifestPath,64000);
    const manifest=JSON.parse(text.toString('utf8'));
    assert(manifest?.schemaVersion===1 && manifest.finalized===true && Array.isArray(manifest.files) && manifest.files.length<=64,'Invalid finalized diagnostic manifest');
    const seen=new Set<string>(); let total=0;
    // Validate and snapshot every byte before any upload.
    const files=[];
    for(const entry of manifest.files) {
      assert(entry && Object.keys(entry).every(k=>['path','sha256','size','test','retry'].includes(k)) && typeof entry.path==='string' && entry.path.startsWith('.command-diagnostics/') && entry.path!=='.command-diagnostics/manifest.json','Invalid diagnostic path');
      assert(!seen.has(entry.path) && /^[a-f0-9]{64}$/.test(entry.sha256) && Number.isSafeInteger(entry.size) && entry.size>=0 && entry.size<=8000000,'Invalid diagnostic identity');
      assert(typeof entry.test==='string' && entry.test.length>0 && entry.test.length<=200 && Number.isSafeInteger(entry.retry) && entry.retry>=0 && entry.retry<=100,'Invalid test/retry identity');
      seen.add(entry.path); total+=entry.size; assert(total<=16000000,'Diagnostic byte bound exceeded');
      bounded.throwIfAborted();
      const body=await readBounded(within(root,entry.path),entry.size);
      assert(body.length===entry.size && createHash('sha256').update(body).digest('hex')===entry.sha256,'Diagnostic hash/size mismatch');
      files.push({entry,body});
    }
    for(const {entry,body} of files) {
      bounded.throwIfAborted();
      const key=`command-diagnostics/${identity.commandId}/${entry.sha256}.json`;
      await upload(key,{schemaVersion:1,...identity,test:entry.test,retry:entry.retry,path:entry.path,sha256:entry.sha256,size:entry.size,bodyBase64:body.toString('base64')},bounded);
      bounded.throwIfAborted();receipts.push({key,sha256:entry.sha256,size:entry.size,test:entry.test,retry:entry.retry});
    }
    return {status:'uploaded',receipts};
  } catch(error:any) {
    return {status:error?.code==='ENOENT'?'absent':bounded.aborted?'cancelled':'failed',receipts};
  }
}
async function readBounded(path:string, maximum:number) {
  assert((await lstat(path)).isFile(),'Diagnostic must be a regular file');
  const file=await open(path,'r');
  try {
    assert((await file.stat()).size<=maximum,'Diagnostic file exceeds bound');
    const bytes=Buffer.alloc(maximum+1);const {bytesRead}=await file.read(bytes,0,bytes.length,0);
    assert(bytesRead<=maximum,'Diagnostic stream exceeds bound');return bytes.subarray(0,bytesRead);
  } finally {await file.close();}
}
