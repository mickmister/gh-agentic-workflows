export class Readiness {
  private jobs=new Map<string,{state:'preparing'|'ready'|'failed';promise:Promise<unknown>;error?:string}>();
  ensure<T>(id:string,prepare:()=>Promise<T>):Promise<T>{
    const existing=this.jobs.get(id);

    if(existing)return existing.promise as Promise<T>;

    const entry={state:'preparing' as 'preparing'|'ready'|'failed',promise:Promise.resolve() as Promise<unknown>,error:undefined as string|undefined};

    this.jobs.set(id,entry);
    entry.promise=Promise.resolve().then(prepare).then(result=>{entry.state='ready';

      return result;},error=>{entry.state='failed';entry.error=String(error);

      throw error;});
    // A background failure remains observable without an unhandled rejection.
    void entry.promise.catch(()=>{});

    return entry.promise as Promise<T>;
  }
  status(){return Object.fromEntries([...this.jobs].map(([id,j])=>[id,{state:j.state,...(j.error?{error:j.error}:{})}]));}
  async wait<T>(id:string,prepare:()=>Promise<T>,signal?:AbortSignal):Promise<T>{
    signal?.throwIfAborted();const shared=this.ensure(id,prepare);

    if(!signal)return shared;

    return new Promise<T>((resolve,reject)=>{const abort=()=>reject(signal.reason);

      signal.addEventListener('abort',abort,{once:true});
      shared.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));

      if(signal.aborted)abort();});
  }
  async settled(){await Promise.allSettled([...this.jobs.values()].map(j=>j.promise));}
}
