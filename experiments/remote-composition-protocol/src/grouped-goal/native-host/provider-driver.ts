import { openaiCompatibleText } from '@tanstack/ai-openai/compatible';
import { openNativeHost, type NativeHostOptions } from './host.js';

/** Prepared library entry only: no CLI, environment reads, credential discovery,
 * or top-level execution. Do not run before recovery/fencing qualification. */
export async function preparedSameHostProviderDriver(
  options:Omit<NativeHostOptions,'adapter'>,
  provider:{baseURL:string;model:string;apiKey:string;enableAfterQualification:boolean},
) {
  if(!provider.enableAfterQualification) throw Error('native host not qualified for provider dispatch');

  const endpoint=new URL(provider.baseURL);

  if(!['127.0.0.1','localhost','[::1]'].includes(endpoint.hostname)) throw Error('same-host endpoint required');

  const adapter=openaiCompatibleText(provider.model,{baseURL:provider.baseURL,apiKey:provider.apiKey,api:'chat-completions',maxRetries:0,timeout:30000});

  return openNativeHost({...options,adapter});
}
