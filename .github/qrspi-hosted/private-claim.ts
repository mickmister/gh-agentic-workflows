import {PutObjectCommand} from '@aws-sdk/client-s3';
import type {PrivateStore} from './storage.ts';
import {assert} from './core.ts';
/** Conditional create, unlike PrivateStore.put's historical preflight. A lost
 * acknowledgement remains uncertain and must never authorize another effect. */
export async function claimPrivateRecord(store:Pick<PrivateStore,'client'|'bucket'|'prefix'>,key:string,value:unknown,signal:AbortSignal,expectedETag?:string) {
  assert(/^[\w/-]+\.json$/.test(key) && !key.split('/').includes('..'),'Invalid claim key');
  const body=JSON.stringify(value);assert(Buffer.byteLength(body)<=16000,'Claim exceeds bound');
  assert(expectedETag===undefined || typeof expectedETag==='string' && expectedETag.length>0 && expectedETag.length<200,'Invalid observed claim version');
  await store.client.send(new PutObjectCommand({Bucket:store.bucket,Key:store.prefix+key,...(expectedETag?{IfMatch:expectedETag}:{IfNoneMatch:'*'}),Body:body,ContentType:'application/json'}),{abortSignal:signal});
}
