import { mkdir, readFile, rename, open, rm } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { assert } from "./validation.ts";
import { validateRequest, digest, engine, type Request } from './execution-contract.ts';

export type State = 'dispatching'|'queued'|'running'|'completed'|'failed'|'canceled'|'uncertain';
export type Record = { schemaVersion: 1; runId: string; requestId: string; requestDigest: string; runtime: string; engine: typeof engine; request: Request; state: State; createdAt: string; updatedAt: string; provider?: { id: string; url?: string; status?: string; conclusion?: string }; cancellationRequested?: boolean; evidence?: unknown; methodologyAcceptance: null };
export interface Provider {
  runtime: string;
  launch(record: Record): Promise<NonNullable<Record['provider']>>;
  status(record: Record, observationSignal?: AbortSignal): Promise<Pick<Record,'state'|'provider'|'evidence'>>;
  cancel(record: Record): Promise<void>;
}
const terminal = (s: State) => ['completed','failed','canceled'].includes(s);

export class Runs {
  readonly root: string;
  constructor(root: string) { this.root = root; assert(isAbsolute(root), 'State directory must be explicit and absolute'); }
  location(id: string) { assert(typeof id === 'string' && /^[a-f0-9]{64}$/.test(id), 'Invalid run ID');

    return join(this.root, id); }
  async read(id: string): Promise<Record> { return JSON.parse(await readFile(join(this.location(id),'record.json'),'utf8')); }
  async save(r: Record) { r.updatedAt = new Date().toISOString(); const p = join(this.location(r.runId),'record.json'); const file = await open(p+'.new','w',0o600);

    try { await file.writeFile(JSON.stringify(r)); await file.sync(); } finally { await file.close(); }

    await rename(p+'.new',p);
    const directory = await open(this.location(r.runId),'r');

    try { await directory.sync(); } finally { await directory.close(); } }
  async locked<T>(id: string, action: () => Promise<T>): Promise<T> {
    this.location(id); // Validate before even creating the state directory or a lock.
    await mkdir(this.root,{recursive:true,mode:0o700});
    const lock = await open(join(this.root, id+'.lock'),'wx',0o600).catch(() => { throw new Error('Run locked; inspect interrupted operations before removing a stale lock'); });

    try { return await action(); } finally { await lock.close(); await rm(join(this.root,id+'.lock')); }
  }
  async launch(input: unknown, provider: Provider): Promise<Record> {
    const request = validateRequest(input), requestDigest = digest({ request, runtime: provider.runtime, engine }), runId = digest({ requestId: request.requestId });

    return this.locked(runId, async () => {
      const old = await this.read(runId).catch((e: any) => { if(e.code !== 'ENOENT') throw e;

        return null; });

      if(old) { assert(old.requestDigest === requestDigest, 'Request ID conflict');

        return old; }

      await mkdir(this.location(runId),{mode:0o700});
      const r: Record = { schemaVersion:1, runId, requestId:request.requestId, requestDigest, runtime:provider.runtime, engine, request, state:'dispatching', createdAt:new Date().toISOString(), updatedAt:new Date().toISOString(), methodologyAcceptance:null };

      await this.save(r); // Durable intent BEFORE a possible provider effect.

      try { r.provider = await provider.launch(r); r.state = 'queued'; } catch { r.state = 'uncertain'; }

      await this.save(r);

      return r;
    });
  }
  async refresh(id: string, provider: Provider, cancel = false, observationSignal?: AbortSignal) {
    return this.locked(id, async () => {
      const r = await this.read(id);

      assert(r.runtime === provider.runtime, 'Transport mismatch');

      if(terminal(r.state) && provider.runtime !== 'github-actions') return r;

      if(cancel) { r.cancellationRequested = true; await this.save(r); await provider.cancel(r); }

      // A crash after intent is also uncertain. status must reconcile by runId, never launch.
      observationSignal?.throwIfAborted();
      const pending = provider.status(r,observationSignal);
      let abort: (() => void) | undefined;

      try {
        const update = observationSignal ? await Promise.race([pending,new Promise<never>((_,fail) => {
          abort = () => fail(observationSignal.reason);
          observationSignal.addEventListener('abort',abort,{once:true});

          if(observationSignal.aborted) abort();
        })]) : await pending;

        observationSignal?.throwIfAborted();
        Object.assign(r,update); await this.save(r);

        return r;
      } finally { if(abort) observationSignal?.removeEventListener('abort',abort); }
      // A late provider observation is ignored, never persisted or redispatched.
    });
  }
  async wait(id: string, provider: Provider, seconds: number) {
    assert(Number.isFinite(seconds) && seconds >= 0 && seconds <= 86400, 'Invalid wait timeout');
    this.location(id);
    const deadline = Date.now()+seconds*1000;
    let record = await this.read(id);

    assert(record.runtime === provider.runtime, 'Transport mismatch');

    while (!terminal(record.state)) {
      const remaining = deadline-Date.now();

      if (remaining <= 0) return { schemaVersion:1, outcome:'timeout', record };

      // This abort bounds observation only, never provider execution. Late status
      // resolution/rejection is consumed and cannot overwrite newer state.
      const observation = new AbortController();
      const timeout = new Error('Caller observation deadline');
      const timer = setTimeout(() => observation.abort(timeout),remaining);
      let next: Record;

      try { next = await this.refresh(id,provider,false,observation.signal); }
      catch(error) { if(error === timeout) return {schemaVersion:1,outcome:'timeout',record};

        throw error; }
      finally { clearTimeout(timer); }

      record = next;

      if (!terminal(record.state)) await new Promise(ok => setTimeout(ok,Math.max(0,Math.min(250,deadline-Date.now()))));
    }

    return { schemaVersion:1, outcome:record.state, record };
  }
}
