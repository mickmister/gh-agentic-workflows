import { spawn } from 'node:child_process';
import { mkdirSync, openSync, writeSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export async function command(argv: string[], options: {directory:string; cwd?:string; env?:NodeJS.ProcessEnv; signal?:AbortSignal; seconds?:number;
  input?:string; stderr?:(chunk:string)=>void}): Promise<{stdout:string;stderr:string;code:number}> {
  if(!argv.length || argv.some(x=>typeof x!=='string'||x.includes('\0'))) throw new Error('Invalid argv');

  options.signal?.throwIfAborted(); mkdirSync(options.directory,{recursive:true,mode:0o700});
  const id=randomUUID(), fd=openSync(join(options.directory,`${id}.log`),'wx',0o600);
  const child=spawn(argv[0],argv.slice(1),{cwd:options.cwd,env:options.env??process.env,detached:true,stdio:['pipe','pipe','pipe']});
  let stdout='',stderr='',bytes=0, failure:unknown, escalation:ReturnType<typeof setTimeout>|undefined;

  const kill=(signal:NodeJS.Signals)=>{try{if(child.pid)process.kill(-child.pid,signal);}catch(e:any){if(e.code!=='ESRCH')throw e;}};

  const stop=()=>{kill('SIGTERM');escalation??=setTimeout(()=>kill('SIGKILL'),2000);};

  const abort=()=>{failure??=options.signal?.reason??new Error('Cancelled');stop();};

  const timer=setTimeout(()=>{failure??=new Error(`Command timeout: ${argv[0]}`);stop();},(options.seconds??1800)*1000);

  options.signal?.addEventListener('abort',abort,{once:true});

  if(options.signal?.aborted)abort();

  child.stdin.on('error',()=>{});child.stdin.end(options.input);
  for(const [name,stream] of [['stdout',child.stdout],['stderr',child.stderr]] as const) stream.on('data',(data:Buffer)=>{
    bytes+=data.length;

    if(bytes>256_000_000){failure??=new Error('Command output bound exceeded');stop();

      return;}

    writeSync(fd,data); const text=data.toString('utf8');

    if(name==='stdout')stdout=(stdout+text).slice(-64000);else{stderr=(stderr+text).slice(-64000);

      try{options.stderr?.(text);}catch(e){failure??=e;stop();}}
  });

  try{
    const result=await new Promise<number>((resolve,reject)=>{child.once('error',reject);child.once('close',code=>resolve(code??-1));});

    if(failure)throw failure;

    if(result!==0)throw Object.assign(new Error(`${argv[0]} exited ${result}: ${stderr.slice(-2000)}`),{code:result,stdout,stderr});

    return {stdout,stderr,code:result};
  }finally{clearTimeout(timer);clearTimeout(escalation);options.signal?.removeEventListener('abort',abort);kill('SIGKILL');closeSync(fd);}
}
