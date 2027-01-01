import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { GoalStore } from '../store.js';
import { digest, equal, id, hash, type Unit } from '../contracts.js';
import { AgentResult, type ResultBinding, type SealedResult } from '../../../../../packages/workflow-tools/src/agent-result.ts';

const vector = z.strictObject({ calls: z.number().int().nonnegative().safe(), tokens: z.number().int().nonnegative().safe(), cost: z.number().int().nonnegative().safe(), wall: z.number().int().nonnegative().safe() });

export type Budget = z.infer<typeof vector>;
const native = z.strictObject({ log: id, thread: id, input: id, incarnation: id });

export const descriptorSchema = z.strictObject({ protocol:z.literal(2), deployment:hash, source:hash, resources:hash, model:hash, tools:hash, result:hash });
export type Descriptor = z.infer<typeof descriptorSchema>;
export type Occurrence = { phase:string; turn:string; role:string; context:string; repair:number; resources:string; descriptor:Descriptor };
export type UsageObservation = { invocation:string; call:string; input:unknown; provider:string; state:'unknown'|'settled'; dimensions:Record<'tokens'|'cost'|'wall', {state:'unknown'} | {state:'reported'; value:number}> };
export type InputOperationObservation = {invocation:string; native:InvocationIntent['native']; input:string; operation:string; run:string; status:'accepted'|'rejected'|'interrupted'|'completed'; delivery:string|null; parentOperation:string|null};
export type WaitObservation = { invocation:string; native:InvocationIntent['native']; input:string; operation:string; run:string; version:string; open:boolean; waits:{id:string;kind:'question'|'interrupt'}[] };
/** Read-only adapters own resources: abort must cancel I/O and release resources.
 * No application client, transaction or mutation capability is passed. */
export type AuthorityAdapters = {
  /** Trusted supervisor + native observer; PID exit alone is insufficient. */
  stoppedWorker?: (reference:string, signal:AbortSignal) => Promise<{invocation:string;permit:string;fence:number;boot:string;pid:number;exitCode:0;nativeAttempts:string[];calls:string[]} | undefined>;
  occurrence: (unit:Unit, generation:number, phase:string, turn:string, role:string, signal:AbortSignal) => Promise<Occurrence | undefined>;
  /** Deployment registry must positively attest no live legacy-v1 authority overlaps. */
  legacyClear: (unit:Unit, signal:AbortSignal) => Promise<boolean>;
  usage?: (reference:string, signal:AbortSignal) => Promise<UsageObservation | undefined>;
  inputOperation?: (reference:string, signal:AbortSignal) => Promise<InputOperationObservation | undefined>;
  waits?: (reference:string, signal:AbortSignal) => Promise<WaitObservation | undefined>;
  consumption?: (obligation:{id:string;invocation:string;kind:string;intent:unknown}, signal:AbortSignal) => Promise<{id:string;invocation:string;kind:string;intent:unknown;receivingIdentity:string;state:'consumed'} | undefined>;
  native?: (reference:string, signal:AbortSignal) => Promise<{invocation:string; permit:string; fence:number; native:InvocationIntent['native']; state:'observed'|'unknown'|'settled'; operation:string} | undefined>;
};
const invocation = z.strictObject({ protocol: z.literal(2), goal: hash, unit: id, phase: id, role: id, turn: id, closure: hash, context: hash, native });

export type InvocationIntent = z.infer<typeof invocation>;
const proofSchema = z.strictObject({ reservation: z.string().uuid(), boot: z.string().uuid(), nonce: z.string().min(32).max(256) });

export type ProcessProof = z.infer<typeof proofSchema>;
export type Permit = { invocation: string; permit: string; fence: number; proof: ProcessProof };
const completionBrand:unique symbol=Symbol('completion-only');

/** Constructor-bound, read/replay-only authority. Never accepted by effect APIs. */
export type CompletionOnly = { readonly invocation:string; readonly [completionBrand]:true };
export type RolePolicy = { principal: string; closure: string; schema: z.ZodType; schemaDigest: string };
export type AuthorityConfig = { workspace: string; actor: string; principal: string; provider:string; roles: Record<string, RolePolicy>; invocationBudget: Budget; goalBudget?: Budget; observationTimeoutMs?:number };
const dimensions = ['calls', 'tokens', 'cost', 'wall'] as const;

function validateJSON(value: unknown) { z.json().parse(value);

  return value; }

function conflict(condition: unknown, message = 'immutable intent conflict'): asserts condition { if (!condition) throw Error(message); }

/** Application facts only. Native ownership and receiving transactions remain independent.
 * Constructor configuration is trusted deployment input, never model-selected policy.
 */
export class ApplicationAuthority {
  readonly config: AuthorityConfig;
  private readonly completions=new WeakSet<CompletionOnly>();
  constructor(readonly store: GoalStore, config: AuthorityConfig, private readonly adapters: AuthorityAdapters) {
    this.config = { ...structuredClone({ ...config, roles: {} }), roles: Object.fromEntries(Object.entries(config.roles).map(([k,v]) => [k, { ...v }])) };
    id.parse(config.workspace); id.parse(config.actor); id.parse(config.principal); id.parse(config.provider);
    vector.parse(config.invocationBudget);

    if(config.goalBudget !== undefined) vector.parse(config.goalBudget);

    const timeout=config.observationTimeoutMs ?? 1000;

    conflict(Number.isSafeInteger(timeout) && timeout>=10 && timeout<=30_000,'invalid observation deadline');

    for (const p of Object.values(config.roles)) { id.parse(p.principal); hash.parse(p.closure); hash.parse(p.schemaDigest); conflict(digest(z.toJSONSchema(p.schema)) === p.schemaDigest, 'schema pin mismatch'); }
  }
  private async observe<T>(read:(signal:AbortSignal)=>Promise<T>):Promise<T> {
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout> | undefined;

    try {
      // Only detached read-only evidence is raced, never a SQL transaction.
      return structuredClone(await Promise.race([
        Promise.resolve().then(()=>read(controller.signal)),
        new Promise<never>((_,reject)=>{timer=setTimeout(()=>{reject(Error('observation deadline exceeded'));controller.abort();},this.config.observationTimeoutMs ?? 1000);}),
      ]));
    } finally { clearTimeout(timer); controller.abort(); }
  }
  async migrate() {
    // Serialize concurrent first setup, including catalog index creation.
    await this.store.transaction(async db => {
      await db.query("select pg_advisory_xact_lock(hashtextextended('gg_application_authority_migration_v2',0))");
      await db.query(`
        create table if not exists aa_invocations(
          workspace text not null, id text primary key, goal text not null references gg_goals(id), binding text not null,
          generation integer not null, intent jsonb not null, principal text not null, budget_limit jsonb not null,
          canceled boolean not null default false, sealed boolean not null default false, seal jsonb,
          unique(workspace,binding,generation,id));
        create table if not exists aa_goal_budgets(workspace text not null,goal text not null,budget_limit jsonb not null,primary key(workspace,goal));
        create table if not exists aa_receivers(invocation text primary key references aa_invocations(id),
          descriptor jsonb not null, state text not null check(state in ('reserved','confirmed','retired')),
          reservation text not null, boot text not null, nonce_digest text not null, deadline timestamptz not null,
          fence bigint not null default 0, permit text, confirm_request text);
        create table if not exists aa_receiver_requests(invocation text not null,reservation text not null,intent jsonb not null,primary key(invocation,reservation));
        create table if not exists aa_calls(invocation text not null references aa_invocations(id),id text not null,intent jsonb not null,
          reserved jsonb not null,charged jsonb not null,settlement jsonb,primary key(invocation,id));
        create table if not exists aa_effects(workspace text not null,id text primary key,invocation text not null references aa_invocations(id),
          domain text not null,slot text not null,intent jsonb not null,state text not null check(state in ('attempted','unknown','applied','rejected','known-unsent')),
          result jsonb,unique(invocation,slot));
        create index if not exists aa_effect_overlap on aa_effects(workspace,domain);
        create table if not exists aa_obligations(workspace text not null,id text primary key,invocation text not null references aa_invocations(id),
          kind text not null,intent jsonb not null,done boolean not null default false,checked bigint not null default 0,
          due timestamptz not null default clock_timestamp(),error text);
        create table if not exists aa_observations(workspace text not null,kind text not null,reference text not null,fact jsonb not null,primary key(workspace,kind,reference));
        create table if not exists aa_logs(workspace text not null,log text not null,incarnation text not null,retired boolean not null default false,primary key(workspace,log));
        create table if not exists aa_children(parent text not null references aa_invocations(id),child text primary key references aa_invocations(id),kind text not null);
        create table if not exists aa_occurrences(invocation text primary key references aa_invocations(id), policy jsonb not null);
        create table if not exists aa_native_identity(workspace text not null,thread text not null,log text not null,input text not null,incarnation text not null,invocation text unique not null references aa_invocations(id),retired boolean not null default false,primary key(workspace,thread),unique(workspace,log,input));
        create table if not exists aa_input_ownership(workspace text not null,log text not null,input text not null,invocation text not null references aa_invocations(id),binding jsonb not null,primary key(workspace,log,input));
        create table if not exists aa_ancestry(invocation text not null references aa_invocations(id),id text not null,fact jsonb not null,primary key(invocation,id));
        create table if not exists aa_native_starts(invocation text not null references aa_invocations(id),permit text not null,fence bigint not null,state text not null check(state in ('retained-unsent','attempted','observed','unknown','settled')),evidence jsonb,primary key(invocation,permit));
        create sequence if not exists aa_rotation;
        create table if not exists aa_history(seq bigserial primary key,workspace text not null,invocation text not null,
          kind text not null,fact jsonb not null,at timestamptz not null default clock_timestamp());
      `);
      // Reserve pre-upgrade inputs too. Ambiguous old lineage is not silently
      // grandfathered into authority; an operator must resolve it separately.
      const inputs=await db.query(`select i.workspace,i.intent->'native'->>'log' as log,i.intent->'native'->>'input' as input,i.id as invocation,'original' as node,jsonb_build_object('kind','original','native',i.intent->'native') as binding from aa_invocations i
        union all select i.workspace,i.intent->'native'->>'log',a.fact->>'input',i.id,a.id,jsonb_build_object('kind','legacy-delivery-reservation','delivery',a.fact) from aa_ancestry a join aa_invocations i on i.id=a.invocation where a.fact->>'kind' in ('answer','resolve','continue')`);
      const seen=new Set<string>();

      for(const input of inputs.rows) {
        const identity=JSON.stringify([input.workspace,input.log,input.input]);

        conflict(!seen.has(identity),'ambiguous pre-upgrade native input ownership');seen.add(identity);
        await db.query('insert into aa_input_ownership values($1,$2,$3,$4,$5) on conflict do nothing',[input.workspace,input.log,input.input,input.invocation,input.binding]);
        const owner=(await db.query('select invocation from aa_input_ownership where workspace=$1 and log=$2 and input=$3',[input.workspace,input.log,input.input])).rows[0];

        conflict(owner.invocation===input.invocation,'pre-upgrade native input ownership conflict');
      }
    });
  }
  /** Narrow model capability: no pool, helper, observer or arbitrary execution callback. */
  modelFacade(key:string) { return Object.freeze({submitResult:(raw:unknown)=>this.seal(key,raw)}); }
  async history(db: pg.PoolClient, invocation: string, kind: string, fact: unknown) {
    validateJSON(fact);
    await db.query('insert into aa_history(workspace,invocation,kind,fact) values($1,$2,$3,$4)', [this.config.workspace, invocation, kind, fact]);
  }
  private async retainEvidence(db:pg.PoolClient,kind:string,reference:string,fact:unknown) {
    await db.query('insert into aa_observations values($1,$2,$3,$4) on conflict do nothing',[this.config.workspace,kind,reference,fact]);
    conflict(equal((await db.query('select fact from aa_observations where workspace=$1 and kind=$2 and reference=$3',[this.config.workspace,kind,reference])).rows[0].fact,fact),'observation reference conflict');
  }
  /** Global goal lock first, then invocation: same order for every mutation, budget and boundary. */
  async locked<T>(key: string, run: (db: pg.PoolClient, row: any) => Promise<T>, factsOnly = false): Promise<T> {
    return this.store.transaction(async db => {
      await db.query("set local lock_timeout='2000ms'; set local statement_timeout='5000ms'");
      const hint = (await db.query('select goal from aa_invocations where workspace=$1 and id=$2', [this.config.workspace,key])).rows[0];

      conflict(hint, 'foreign invocation');
      conflict((await db.query('select id from gg_goals where id=$1 and actor=$2 for update',[hint.goal,this.config.actor])).rowCount, 'foreign goal');
      const row = (await db.query('select * from aa_invocations where workspace=$1 and id=$2 for update',[this.config.workspace,key])).rows[0];

      conflict(row && row.principal === this.config.principal, 'foreign principal');
      const role=this.config.roles[row.intent.role];

      conflict(role && role.principal===row.principal && role.closure===row.intent.closure,'foreign registry role');

      if (!factsOnly) await this.current(db,row);

      return run(db,row);
    });
  }
  /** Receiving services call while holding the same goal/invocation locks. */
  async validateBoundary(db:pg.PoolClient,row:any) { await this.current(db,row); }
  private async current(db: pg.PoolClient, row: any) {
    const view = await this.store.inspect(row.goal,this.config.actor,db);
    const unit = view.units.find(u => u.binding === row.binding)?.unit;

    conflict(unit,'missing retained unit');
    const scope = await this.store.execution(row.goal,this.config.actor,unit,db);

    conflict(scope.workspace === this.config.workspace && scope.generation === row.generation, 'stale generation');
    conflict(await this.observe(signal=>this.adapters.legacyClear(unit,signal)),'legacy-v1 overlap');
    const intent = invocation.parse(row.intent), policy = this.config.roles[intent.role];

    conflict(policy && policy.principal === row.principal && policy.closure === intent.closure, 'revoked role closure');
    const retained = (await db.query('select policy from aa_occurrences where invocation=$1',[row.id])).rows[0];
    const resolved = await this.observe(signal=>this.adapters.occurrence(unit,scope.generation,intent.phase,intent.turn,intent.role,signal));

    conflict(retained && resolved && equal(retained.policy,resolved),'revoked occurrence policy');
    conflict((await db.query('select invocation from aa_native_identity where invocation=$1 and not retired',[row.id])).rowCount,'retired native identity');
    conflict(!row.canceled && !row.sealed,'cancel/seal barrier');
  }
  async admit(raw: InvocationIntent) {
    const intent = invocation.parse(raw), policy = this.config.roles[intent.role];

    conflict(policy && policy.principal === this.config.principal && policy.closure === intent.closure,'unauthorized role closure');

    return this.store.transaction(async db => {
      conflict((await db.query('select id from gg_goals where id=$1 and actor=$2 for update',[intent.goal,this.config.actor])).rowCount,'foreign goal');
      const view = await this.store.inspect(intent.goal,this.config.actor,db), unit = view.units.find(u => u.id === intent.unit)?.unit;

      conflict(unit,'foreign unit');
      const scope = await this.store.execution(intent.goal,this.config.actor,unit,db);

      conflict(scope.workspace === this.config.workspace,'foreign workspace');
      conflict(await this.observe(signal=>this.adapters.legacyClear(unit,signal)),'legacy-v1 overlap/translation forbidden');
      // Closure must include exact accepted workflow resources, source, role and result schema.
      conflict(policy.closure === digest({ workflow: unit.workflow, source: unit.input.source, role: intent.role, schema: policy.schemaDigest }), 'closure does not match accepted source');
      const occurrence = await this.observe(signal=>this.adapters.occurrence(unit,scope.generation,intent.phase,intent.turn,intent.role,signal));

      conflict(occurrence && occurrence.phase === intent.phase && occurrence.turn === intent.turn && occurrence.role === intent.role && occurrence.context === intent.context && occurrence.resources === unit.workflow.resources && Number.isSafeInteger(occurrence.repair) && occurrence.repair >= 0,'unadmitted occurrence/context');
      descriptorSchema.parse(occurrence.descriptor);
      conflict(occurrence.descriptor.source === digest(unit.input.source) && occurrence.descriptor.resources === unit.workflow.resources && occurrence.descriptor.result === policy.schemaDigest,'descriptor policy mismatch');
      const key = digest([this.config.workspace,scope.binding,scope.generation,intent.phase,intent.role,intent.turn]);

      await db.query('insert into aa_invocations(workspace,id,goal,binding,generation,intent,principal,budget_limit) values($1,$2,$3,$4,$5,$6,$7,$8) on conflict do nothing', [this.config.workspace,key,intent.goal,scope.binding,scope.generation,intent,this.config.principal,this.config.invocationBudget]);
      const row = (await db.query('select * from aa_invocations where id=$1',[key])).rows[0];

      conflict(equal(row.intent,intent) && row.principal === this.config.principal && equal(row.budget_limit,this.config.invocationBudget));
      await db.query('insert into aa_occurrences values($1,$2) on conflict do nothing',[key,occurrence]);
      conflict(equal((await db.query('select policy from aa_occurrences where invocation=$1',[key])).rows[0].policy,occurrence));
      // Native children may share L, never H/N0; application identity tombstones are never recycled.
      await db.query('insert into aa_logs(workspace,log,incarnation) values($1,$2,$3) on conflict do nothing',[this.config.workspace,intent.native.log,intent.native.incarnation]);
      const log=(await db.query('select * from aa_logs where workspace=$1 and log=$2',[this.config.workspace,intent.native.log])).rows[0];

      conflict(log && !log.retired && log.incarnation===intent.native.incarnation,'native log incarnation conflict');
      await db.query('insert into aa_native_identity(workspace,thread,log,input,incarnation,invocation) values($1,$2,$3,$4,$5,$6) on conflict do nothing',[this.config.workspace,intent.native.thread,intent.native.log,intent.native.input,intent.native.incarnation,key]);
      const ownership = (await db.query('select * from aa_native_identity where workspace=$1 and thread=$2',[this.config.workspace,intent.native.thread])).rows[0];

      conflict(ownership && ownership.invocation === key && !ownership.retired && ownership.log === intent.native.log && ownership.input === intent.native.input && ownership.incarnation === intent.native.incarnation,'native ownership conflict');
      await this.reserveInput(db,key,intent.native,{kind:'original',native:intent.native});
      await this.current(db,row);
      // Versioned explicit policy; old vector rows remain explicit. JSON null is
      // an admitted absence of an aggregate cap, never an invocation-limit waiver.
      const aggregate = this.config.goalBudget ?? {version:1,mode:'omitted'};

      await db.query('insert into aa_goal_budgets values($1,$2,$3) on conflict do nothing',[this.config.workspace,intent.goal,aggregate]);
      const b = (await db.query('select budget_limit from aa_goal_budgets where workspace=$1 and goal=$2',[this.config.workspace,intent.goal])).rows[0];

      conflict(equal(b.budget_limit,aggregate),'goal budget policy conflict');
      await this.obligation(db,key,'native-input',intent.native);

      return key;
    });
  }
  async obligation(db: pg.PoolClient, key: string, kind: string, intent: unknown) {
    validateJSON(intent); const oid = digest([key,kind,intent]);
    const inserted = await db.query('insert into aa_obligations(workspace,id,invocation,kind,intent) values($1,$2,$3,$4,$5) on conflict do nothing returning id',[this.config.workspace,oid,key,kind,intent]);

    if (inserted.rowCount) await this.history(db,key,kind,{ id: oid, intent });

    return oid;
  }
  async reserve(key: string, raw: ProcessProof, descriptor: unknown, ttlMs = 30_000) {
    const p = proofSchema.parse(raw);

    descriptorSchema.parse(descriptor);
    conflict(Number.isSafeInteger(ttlMs) && ttlMs > 0 && ttlMs <= 300_000,'invalid reservation TTL');

    return this.locked(key,async db => {
      const occurrence = (await db.query('select policy from aa_occurrences where invocation=$1',[key])).rows[0].policy;

      conflict(equal(descriptor,occurrence.descriptor),'descriptor outside admitted policy; v1 translation forbidden');
      const request = { protocol: 2, boot: p.boot, nonce: digest(p.nonce), descriptor, ttlMs };
      const oldRequest = (await db.query('select intent from aa_receiver_requests where invocation=$1 and reservation=$2',[key,p.reservation])).rows[0];

      if (oldRequest) conflict(equal(oldRequest.intent,request));

      const old = (await db.query('select *, deadline>clock_timestamp() as live from aa_receivers where invocation=$1 for update',[key])).rows[0];

      if (old) {
        conflict(equal(old.descriptor,descriptor),'receiver descriptor conflict');

        if (old.reservation === p.reservation) { conflict(old.boot === p.boot && old.nonce_digest === digest(p.nonce));

          return { state: old.state, reservation: p.reservation }; }

        conflict(!oldRequest,'retired reservation cannot be reused');
        conflict(old.state === 'retired' || (old.state === 'reserved' && !old.live),'receiver already reserved/confirmed');
      }

      await db.query('insert into aa_receiver_requests values($1,$2,$3)',[key,p.reservation,request]);
      await db.query(`insert into aa_receivers(invocation,descriptor,state,reservation,boot,nonce_digest,deadline) values($1,$2,'reserved',$3,$4,$5,clock_timestamp()+$6*interval '1 millisecond')
        on conflict(invocation) do update set state='reserved',reservation=$3,boot=$4,nonce_digest=$5,deadline=clock_timestamp()+$6*interval '1 millisecond',permit=null,confirm_request=null`,[key,descriptor,p.reservation,p.boot,digest(p.nonce),ttlMs]);
      await this.history(db,key,'reserved',{reservation:p.reservation,boot:p.boot});

      return { state: 'reserved', reservation: p.reservation };
    });
  }
  private async receiver(db: pg.PoolClient, key: string, p: ProcessProof) {
    proofSchema.parse(p);
    const r = (await db.query('select *,deadline>clock_timestamp() as live from aa_receivers where invocation=$1 for update',[key])).rows[0];

    conflict(r && r.reservation === p.reservation && r.boot === p.boot && r.nonce_digest === digest(p.nonce),'process proof mismatch');

    return r;
  }
  async confirm(key: string, proof: ProcessProof, request: string): Promise<Permit> {
    z.string().uuid().parse(request);

    return this.locked(key, async db => {
      const r = await this.receiver(db,key,proof);

      if (r.state === 'confirmed') { conflict(r.confirm_request === request,'confirm request conflict');

        return { invocation:key,permit:r.permit,fence:Number(r.fence),proof }; }

      conflict(r.state === 'reserved' && r.live,'reservation expired or retired');
      const permit = randomUUID(), fence = Number(r.fence)+1;

      await db.query("update aa_receivers set state='confirmed',fence=$2,permit=$3,confirm_request=$4 where invocation=$1",[key,fence,permit,request]);
      await this.history(db,key,'confirmed',{permit,fence,request});
      await db.query("insert into aa_native_starts values($1,$2,$3,'retained-unsent',null)",[key,permit,fence]);
      await this.obligation(db,key,'native-start',{permit,fence});

      return { invocation:key,permit,fence,proof };
    });
  }
  /** Retain before a future trusted native gateway sends. This method does not send. */
  async attemptNative(permit:Permit) {
    return this.locked(permit.invocation,async db=>{
      await this.checkPermit(db,permit);
      const r=(await db.query('select * from aa_native_starts where invocation=$1 and permit=$2 for update',[permit.invocation,permit.permit])).rows[0];

      conflict(r && Number(r.fence)===permit.fence,'native identity mismatch');

      if(r.state==='retained-unsent') {
        await db.query("update aa_native_starts set state='attempted' where invocation=$1 and permit=$2",[permit.invocation,permit.permit]);
        await this.history(db,permit.invocation,'native-attempted',{permit:permit.permit,fence:permit.fence});
      }
    });
  }
  async observeNative(permit:Permit, reference:string) {
    id.parse(reference);
    const evidence=await this.observe(signal=>this.adapters.native?.(reference,signal) ?? Promise.resolve(undefined));

    return this.locked(permit.invocation,async(db,row)=>{
      await this.checkPermit(db,permit);
      const r=(await db.query('select * from aa_native_starts where invocation=$1 and permit=$2 for update',[row.id,permit.permit])).rows[0];

      conflict(r && r.state!=='retained-unsent','native attempt required');

      if(!evidence) { if(!r.evidence) await db.query("update aa_native_starts set state='unknown' where invocation=$1 and permit=$2",[row.id,permit.permit]);

        return 'unknown'; }

      conflict(evidence.invocation===row.id && evidence.permit===permit.permit && evidence.fence===permit.fence && equal(evidence.native,row.intent.native),'native observation mismatch');
      id.parse(evidence.operation); conflict(['observed','unknown','settled'].includes(evidence.state),'invalid native state');
      await this.retainEvidence(db,'native',reference,evidence);

      if(r.evidence) {
        if(equal(r.evidence,{reference,evidence})) return evidence.state;

        conflict(r.state!=='settled' && evidence.state==='settled' && r.evidence.evidence.operation===evidence.operation,'native evidence conflict');
      }

      await db.query('update aa_native_starts set state=$3,evidence=$4 where invocation=$1 and permit=$2',[row.id,permit.permit,evidence.state,{reference,evidence}]);
      const operation={kind:'native-operation',native:evidence.native,operation:evidence.operation,permit:permit.permit,fence:permit.fence};
      const operationKey='operation:'+evidence.operation;
      const prior=(await db.query('select fact from aa_ancestry where invocation=$1 and id=$2',[row.id,operationKey])).rows[0];

      if(prior) conflict(equal(prior.fact,operation),'operation ancestry conflict');
      else await db.query('insert into aa_ancestry values($1,$2,$3)',[row.id,operationKey,operation]);

      await this.history(db,row.id,'native-observed',{reference,evidence});

      if(evidence.state==='settled') await this.settle(db,row.id,'native-start',{permit:permit.permit,fence:permit.fence},{reference,evidence});

      return evidence.state;
    },true);
  }
  private async settle(db:pg.PoolClient,key:string,kind:string,intent:unknown,evidence:unknown) {
    const oid=digest([key,kind,intent]);
    const r=(await db.query('select * from aa_obligations where id=$1 and invocation=$2 for update',[oid,key])).rows[0];

    conflict(r,'missing obligation');
    const prior=(await db.query("select fact from aa_history where invocation=$1 and kind='obligation-settled' and fact->>'id'=$2",[key,oid])).rows[0];
    const fact={id:oid,evidence};

    if(prior) { conflict(equal(prior.fact,fact));

      return; }

    await db.query('update aa_obligations set done=true,error=null where id=$1',[oid]);
    await this.history(db,key,'obligation-settled',fact);
  }
  /** Trusted accepted-revision integration. Fence every prior executor first; attempted
   * native work/calls cannot be wished stopped. Unknown effects continue blocking overlap. */
  async advanceAcceptedRevision(key:string) {
    return this.locked(key,async(db,row)=>{
      const active=(await db.query("select * from aa_native_starts where invocation in(select id from aa_invocations where binding=$1) and state not in ('retained-unsent','settled')",[row.binding])).rows;

      conflict(!active.length,'native settlement required before repair');
      const calls=(await db.query("select c.id from aa_calls c join aa_invocations i on i.id=c.invocation where i.binding=$1 and c.settlement is null and not exists(select 1 from aa_effects e where c.id='effect:'||e.id and e.invocation=c.invocation)",[row.binding])).rows;

      conflict(!calls.length,'provider settlement required before repair');
      const view=await this.store.inspect(row.goal,this.config.actor,db); const unit=view.units.find(u=>u.binding===row.binding)?.unit;

      conflict(unit,'missing unit');
      const scope=await this.store.advanceExecution(row.goal,this.config.actor,unit,db);

      await db.query("update aa_receivers set state='retired',fence=fence+1 where invocation in(select id from aa_invocations where binding=$1)",[row.binding]);
      await db.query('update aa_invocations set canceled=true where binding=$1',[row.binding]);
      await this.history(db,key,'accepted-revision-fenced',{scope});

      return scope;
    },true);
  }
  /** Same-I reattachment, distinct from generation repair. The constructor's
   * trusted supervisor must attest exit AND actual stopped attempts/call facts.
   * Unknown external usage/effects cannot be settled by this method. */
  async retireStoppedWorker(permit:Permit,reference:string) {
    const fact=await this.observe(signal=>this.adapters.stoppedWorker?.(reference,signal)??Promise.resolve(undefined));

    conflict(fact&&fact.invocation===permit.invocation&&fact.permit===permit.permit&&fact.fence===permit.fence&&fact.boot===permit.proof.boot&&fact.exitCode===0&&Number.isSafeInteger(fact.pid)&&fact.pid>0&&fact.nativeAttempts.length>0,'missing typed worker stop facts');

    return this.locked(permit.invocation,async(db)=>{
      await this.checkPermit(db,permit);
      const calls=(await db.query('select id,settlement from aa_calls where invocation=$1',[permit.invocation])).rows;

      conflict(calls.every(c=>c.settlement)&&equal(calls.map(c=>c.id).sort(),[...fact.calls].sort()),'unsettled or mismatched worker calls');
      conflict(!(await db.query("select id from aa_effects where invocation=$1 and state in ('attempted','unknown')",[permit.invocation])).rowCount,'unknown external effect');
      await this.retainEvidence(db,'stopped-worker-v3',reference,fact);
      await db.query("update aa_native_starts set state='settled',evidence=$3 where invocation=$1 and permit=$2",[permit.invocation,permit.permit,{reference,fact}]);
      await this.settle(db,permit.invocation,'native-start',{permit:permit.permit,fence:permit.fence},{reference,fact});
      await db.query("update aa_receivers set state='retired',fence=fence+1 where invocation=$1",[permit.invocation]);
      await this.history(db,permit.invocation,'worker-retired-v3',{reference,fact});
    });
  }
  /** Positive local no-send proof: retirement and every boundary entry serialize on these locks. */
  async retireUnsent(permit:Permit) {
    return this.locked(permit.invocation,async db=>{
      await this.checkPermit(db,permit);
      const r=(await db.query('select * from aa_native_starts where invocation=$1 and permit=$2 for update',[permit.invocation,permit.permit])).rows[0];

      conflict(r?.state==='retained-unsent','native attempted; trusted settlement required');
      conflict(!(await db.query('select id from aa_calls where invocation=$1 and settlement is null',[permit.invocation])).rowCount,'outstanding calls');
      conflict(!(await db.query("select id from aa_effects where invocation=$1 and state in ('attempted','unknown')",[permit.invocation])).rowCount,'outstanding effects');
      const evidence={kind:'retired-before-attempt',permit:permit.permit,fence:permit.fence};

      await db.query("update aa_receivers set state='retired',fence=fence+1 where invocation=$1",[permit.invocation]);
      await db.query("update aa_native_starts set state='settled',evidence=$3 where invocation=$1 and permit=$2",[permit.invocation,permit.permit,evidence]);
      await this.settle(db,permit.invocation,'native-start',{permit:permit.permit,fence:permit.fence},evidence);
      await this.history(db,permit.invocation,'retired-unsent',evidence);
    },true);
  }
  private async reserveInput(db:pg.PoolClient,key:string,identity:InvocationIntent['native'],binding:unknown) {
    await db.query('insert into aa_input_ownership values($1,$2,$3,$4,$5) on conflict do nothing',[this.config.workspace,identity.log,identity.input,key,binding]);
    const old=(await db.query('select * from aa_input_ownership where workspace=$1 and log=$2 and input=$3',[this.config.workspace,identity.log,identity.input])).rows[0];

    conflict(old.invocation===key && equal(old.binding,binding),'native input ownership/payload conflict');
    // Also fence identities retained before this table was introduced.
    const original=(await db.query('select invocation from aa_native_identity where workspace=$1 and log=$2 and input=$3',[this.config.workspace,identity.log,identity.input])).rows[0];

    conflict(!original || (original.invocation===key && (binding as any).kind==='original'),'original input cannot be delivery input');
  }
  /** Immutable receiving-native input/operation ancestry. Missing observer integration
   * cannot be filled by caller labels or inferred from application delivery rows. */
  async linkInputOperation(key:string,reference:string) {
    id.parse(reference);
    const raw=await this.observe(signal=>this.adapters.inputOperation?.(reference,signal) ?? Promise.resolve(undefined));

    conflict(raw,'native input observation unavailable');
    const evidence=z.strictObject({invocation:id,native,input:id,operation:id,run:id,status:z.enum(['accepted','rejected','interrupted','completed']),delivery:id.nullable(),parentOperation:id.nullable()}).parse(raw);

    return this.locked(key,async(db,row)=>{
      conflict(evidence.invocation===key && equal(evidence.native,row.intent.native),'input observation ownership mismatch');
      await this.retainEvidence(db,'input-operation',reference,evidence);

      if(evidence.delivery) {
        const d=(await db.query('select fact from aa_ancestry where invocation=$1 and id=$2',[key,evidence.delivery])).rows[0];

        conflict(d && ['answer','resolve','continue'].includes(d.fact.kind) && d.fact.input===evidence.input && d.fact.originOperation===evidence.parentOperation,'delivery operation mismatch');
      } else conflict(evidence.input===row.intent.native.input && evidence.parentOperation===null,'original input mismatch');

      const binding={kind:'observed-operation',native:evidence.native,input:evidence.input,operation:evidence.operation,run:evidence.run,delivery:evidence.delivery,parentOperation:evidence.parentOperation};

      if(!evidence.delivery) {
        const start=(await db.query('select fact from aa_ancestry where invocation=$1 and id=$2',[key,'operation:'+evidence.operation])).rows[0];

        conflict(start && start.fact.kind==='native-operation','unobserved original operation');
      }

      if(evidence.parentOperation) conflict((await db.query('select id from aa_ancestry where invocation=$1 and id=$2',[key,'operation-binding:'+evidence.parentOperation])).rowCount,'missing operation parent');

      // Mapping identity is immutable; receipt/status events may evolve without
      // rewriting the input, run, parent or original start mapping.
      for(const oid of ['input-operation:'+evidence.input,'operation-binding:'+evidence.operation]) {
        const prior=(await db.query('select fact from aa_ancestry where invocation=$1 and id=$2',[key,oid])).rows[0];

        if(prior) conflict(equal(prior.fact,binding),'input operation observation conflict');
        else await db.query('insert into aa_ancestry values($1,$2,$3)',[key,oid,binding]);
      }

      if(evidence.delivery) {
        const oid='operation:'+evidence.operation;
        const prior=(await db.query('select fact from aa_ancestry where invocation=$1 and id=$2',[key,oid])).rows[0];

        if(prior) conflict(equal(prior.fact,binding),'operation ancestry conflict');
        else await db.query('insert into aa_ancestry values($1,$2,$3)',[key,oid,binding]);
      }

      await this.history(db,key,'input-operation-linked',{reference,evidence});
    },true);
  }
  async retainChild(parent:string,child:string,kind:'native'|'application') {
    conflict(parent!==child && ['native','application'].includes(kind),'invalid child relationship');

    return this.locked(parent,async(db,row)=>{
      const c=(await db.query('select * from aa_invocations where id=$1 and workspace=$2',[child,this.config.workspace])).rows[0];

      conflict(c && c.principal===this.config.principal && c.goal===row.goal,'foreign child');
      conflict(c.intent.native.thread!==row.intent.native.thread,'child cannot replace caller conversation');

      if(kind==='native') conflict(c.intent.native.log===row.intent.native.log,'native child must share log');

      const old=(await db.query('select * from aa_children where child=$1',[child])).rows[0];

      if(old) {conflict(old.parent===parent && old.kind===kind);

        return;}

      // locked() holds the shared goal lock through commit, serializing both edge
      // kinds. Follow parent ancestry with UNION (not UNION ALL): even malformed
      // pre-existing cycles visit each invocation only once.
      const cycle=await db.query(`with recursive ancestors(id) as (
        select $1::text union select c.parent from aa_children c join ancestors a on c.child=a.id
      ) select 1 from ancestors where id=$2 limit 1`,[parent,child]);

      conflict(!cycle.rowCount,'child relationship cycle');
      await db.query('insert into aa_children values($1,$2,$3)',[parent,child,kind]);
      await this.history(db,parent,'child-retained',{child,kind,caller:row.intent.native,conversation:c.intent.native});
    });
  }
  /** Append-only application ancestry, not fabricated native receipts. Native observations use the bound observer. */
  async retainDelivery(key:string,raw:unknown) {
    const delivery=z.strictObject({id,kind:z.enum(['answer','resolve','continue']),originInput:id,originOperation:id,originRun:id,observation:id,waits:z.array(id).min(1),input:id,payload:hash,parent:id.nullable()}).parse(raw);

    conflict(new Set(delivery.waits).size===delivery.waits.length,'duplicate waits');
    const observed=await this.observe(signal=>this.adapters.waits?.(delivery.observation,signal) ?? Promise.resolve(undefined));
    const projection=z.strictObject({invocation:id,native,input:id,operation:id,run:id,version:id,open:z.boolean(),waits:z.array(z.strictObject({id,kind:z.enum(['question','interrupt'])})).min(1)}).parse(observed);

    return this.locked(key,async(db,row)=>{
      const old=(await db.query('select fact from aa_ancestry where invocation=$1 and id=$2',[key,delivery.id])).rows[0];

      if(old) {conflict(equal(old.fact,delivery));await this.retainEvidence(db,'waits',delivery.observation,projection);

        return;}

      conflict(!delivery.id.startsWith('operation:') && !delivery.id.startsWith('operation-binding:') && !delivery.id.startsWith('input-operation:'),'reserved ancestry identity');
      let parentInput=row.intent.native.input;

      if(delivery.parent) {
        const parent=(await db.query('select fact from aa_ancestry where invocation=$1 and id=$2',[key,delivery.parent])).rows[0];

        conflict(parent && ['answer','resolve','continue'].includes(parent.fact.kind),'parent must be delivery');
        parentInput=parent.fact.input;
      }

      conflict(delivery.originInput===parentInput,'origin/parent input mismatch');
      const operation=(await db.query('select fact from aa_ancestry where invocation=$1 and id=$2',[key,'operation-binding:'+delivery.originOperation])).rows[0]?.fact;

      conflict(operation && operation.input===delivery.originInput && operation.run===delivery.originRun && operation.delivery===delivery.parent,'unobserved origin/parent/run operation');
      conflict(projection.invocation===key && equal(projection.native,row.intent.native) && projection.input===delivery.originInput && projection.operation===delivery.originOperation && projection.run===delivery.originRun && projection.open,'wait observation ownership/open mismatch');
      conflict(new Set(projection.waits.map(w=>w.id)).size===projection.waits.length,'duplicate observed waits');
      const selected=projection.waits.filter(w=>delivery.waits.includes(w.id));

      conflict(selected.length===delivery.waits.length,'invented wait');

      if(delivery.kind==='answer') conflict(selected.length===1 && selected[0].kind==='question','question required');
      else conflict(selected.every(w=>w.kind==='interrupt') && equal([...delivery.waits].sort(),projection.waits.filter(w=>w.kind==='interrupt').map(w=>w.id).sort()),'full interrupt group required');

      await this.retainEvidence(db,'waits',delivery.observation,projection);
      await this.reserveInput(db,key,{...row.intent.native,input:delivery.input},{kind:'delivery',delivery,projection});
      await db.query('insert into aa_ancestry values($1,$2,$3)',[key,delivery.id,delivery]);
      await this.history(db,key,'delivery-retained',{delivery,projection}); await this.obligation(db,key,'delivery',delivery);
    });
  }
  async checkPermit(db: pg.PoolClient, permit: Permit) {
    const r = await this.receiver(db,permit.invocation,permit.proof);

    conflict(r.state === 'confirmed' && r.permit === permit.permit && Number(r.fence) === permit.fence,'stale permit');
  }
  /** Permanent application identity tombstone; does not delete a native log or prove
   * downstream archival. All boundary/return obligations must already be consumed. */
  async retireIdentity(key:string) {
    return this.locked(key,async(db,row)=>{
      const receiver=(await db.query('select state from aa_receivers where invocation=$1 for update',[key])).rows[0];

      conflict(!receiver || receiver.state==='retired','live receiver');
      conflict(!(await db.query('select id from aa_obligations where invocation=$1 and not done',[key])).rowCount,'outstanding obligations');
      conflict(!(await db.query('select id from aa_calls where invocation=$1 and settlement is null',[key])).rowCount,'outstanding calls');
      await db.query('update aa_native_identity set retired=true where invocation=$1',[key]);
      const others=(await db.query('select invocation from aa_native_identity where workspace=$1 and log=$2 and not retired',[this.config.workspace,row.intent.native.log])).rows;

      if(!others.length) await db.query('update aa_logs set retired=true where workspace=$1 and log=$2',[this.config.workspace,row.intent.native.log]);

      await this.history(db,key,'identity-tombstone',{native:row.intent.native});
    },true);
  }
  /** No arbitrary stop assertion. Pending attempted native/effect/call obligations must settle first. */
  async revoke(key: string) {
    return this.locked(key,async db => {
      const pending = (await db.query("select id from aa_obligations where invocation=$1 and not done and kind in ('native-start','effect-reconcile')",[key])).rows;
      const calls = (await db.query('select id from aa_calls where invocation=$1 and settlement is null',[key])).rows;

      conflict(!pending.length && !calls.length,'outstanding boundaries require reconciliation');
      await db.query("update aa_receivers set state='retired',fence=fence+1 where invocation=$1",[key]);
      await this.history(db,key,'revoked',{});
    },true);
  }
  async cancel(key: string) {
    return this.locked(key,async db => {
      await db.query('update aa_invocations set canceled=true where id=$1',[key]);
      await this.history(db,key,'cancel',{}); await this.obligation(db,key,'stop',{});
    },true);
  }
  /** Unknown usage retains the entire reservation; settlement only from a trusted provider adapter. */
  async reserveCall(permit: Permit, call: string, input: unknown, raw: Budget) {
    id.parse(call); validateJSON(input); const amount = vector.parse(raw);

    conflict(amount.calls > 0,'call reservation required');

    return this.locked(permit.invocation,async (db,row) => {
      await this.checkPermit(db,permit);
      const intent = { input, amount, provider:this.config.provider }, old = (await db.query('select intent from aa_calls where invocation=$1 and id=$2',[row.id,call])).rows[0];

      if (old) { conflict(equal(old.intent,intent));

        return; }

      const all = (await db.query('select c.invocation,c.charged from aa_calls c join aa_invocations i on i.id=c.invocation where i.workspace=$1 and i.goal=$2',[this.config.workspace,row.goal])).rows;
      const policy = (await db.query('select budget_limit from aa_goal_budgets where workspace=$1 and goal=$2',[this.config.workspace,row.goal])).rows[0]?.budget_limit;

      conflict(policy,'missing admitted aggregate policy');
      const omitted = policy.version===1 && policy.mode==='omitted';

      conflict(omitted ? this.config.goalBudget===undefined : equal(policy,this.config.goalBudget),'goal budget policy conflict');
      const goalLimit = omitted ? undefined : vector.parse(policy);

      for (const d of dimensions) {
        conflict(all.filter(r => r.invocation === row.id).reduce((n,r) => n+r.charged[d],0)+amount[d] <= row.budget_limit[d], 'invocation budget exhausted');

        if(goalLimit) conflict(all.reduce((n,r) => n+r.charged[d],0)+amount[d] <= goalLimit[d], 'goal budget exhausted');
      }

      await db.query('insert into aa_calls values($1,$2,$3,$4,$4,null)',[row.id,call,intent,amount]);
      await this.history(db,row.id,'budget-reserved',{call,amount});
      await this.obligation(db,row.id,'call-reconcile',{call});
    });
  }
  async reconcileCall(key: string, call: string, reference: string) {
    id.parse(reference);
    const rawObservation = await this.observe(signal=>this.adapters.usage?.(reference,signal) ?? Promise.resolve(undefined));

    conflict(rawObservation,'unbound usage observation');
    const dimension=z.discriminatedUnion('state',[z.strictObject({state:z.literal('unknown')}),z.strictObject({state:z.literal('reported'),value:z.number().int().nonnegative().safe()})]);
    const observation=z.strictObject({invocation:id,call:id,input:z.json(),provider:id,state:z.enum(['unknown','settled']),dimensions:z.strictObject({tokens:dimension,cost:dimension,wall:dimension})}).parse(rawObservation);

    conflict(observation.invocation === key && observation.call === call,'unbound usage observation');

    return this.locked(key,async db => {
      const r = (await db.query('select * from aa_calls where invocation=$1 and id=$2 for update',[key,call])).rows[0];

      conflict(r,'unknown call');
      conflict(equal(r.intent.input,observation.input) && observation.provider===r.intent.provider && observation.provider===this.config.provider,'usage input/provider mismatch');
      await this.retainEvidence(db,'usage',reference,observation);
      const actual:Budget = {...r.reserved};

      for (const d of ['tokens','cost','wall'] as const) {
        const report = observation.dimensions[d];

        conflict(report && (report.state === 'unknown' || report.state === 'reported'),'missing usage dimension');

        if(report.state === 'reported') { conflict(Number.isSafeInteger(report.value) && report.value >= 0 && report.value <= r.reserved[d],'usage exceeds reservation'); actual[d] = report.value; }
      }

      if(observation.state==='unknown') {
        conflict(!r.settlement,'settled call cannot become unknown');
        await this.history(db,key,'usage-unknown',{call,reference,observation});

        return;
      }

      const settlement = { actual,reference,observation };

      if (r.settlement) { conflict(equal(r.settlement,settlement));

        return; }

      await db.query('update aa_calls set charged=$3,settlement=$4 where invocation=$1 and id=$2',[key,call,actual,settlement]);
      await this.history(db,key,'budget-settled',{call,settlement});
      await this.settle(db,key,'call-reconcile',{call},settlement);
    },true);
  }
  /** Revalidate the complete independent schema/binding/receipt, including on restart. */
  async retainedResult(key:string):Promise<SealedResult|undefined> {
    const row=await this.locked(key,async(db,r)=>{await this.current(db,{...r,sealed:false});

      return r;},true);
    const intent=invocation.parse(row.intent), policy=this.config.roles[intent.role];

    conflict(policy&&policy.principal===this.config.principal&&policy.closure===intent.closure,'result policy revoked');
    const binding:ResultBinding={invocation:key,session:intent.native.thread,occurrence:intent.phase,contextDigest:intent.context,schemaDigest:policy.schemaDigest};

    return new AgentResult(binding,{read:async()=>row.seal??undefined,write:async()=>{throw Error('read only');}},payload=>policy.schema.parse(payload),new AbortController().signal).read();
  }
  async completionOnly(key:string):Promise<CompletionOnly> {
    conflict(await this.retainedResult(key),'valid retained result required');
    const cap=Object.freeze({invocation:key,[completionBrand]:true as const});

    this.completions.add(cap);

    return cap;
  }
  async checkCompletion(cap:CompletionOnly) {
    conflict(this.completions.has(cap),'foreign completion capability');
    conflict(await this.retainedResult(cap.invocation),'valid retained result required');
  }
  /** Fixed local result execution: semantic identity, not a native tool-call ID.
   * Positive seal facts settle execution only; all unmeasured dimensions stay charged. */
  async nativeResult(key:string,payload:unknown,permit?:Permit,budget?:Budget) {
    const intent={key:'native-result-v1',payload}, call=digest(['native-result-v1',key]);
    const retained=await this.retainedResult(key);

    if(retained) conflict(retained.key===intent.key&&equal(retained.payload,payload),'result intent conflict');
    else {
      conflict(permit&&permit.invocation===key&&budget,'execution permit and budget required');
      await this.reserveCall(permit,call,{version:'native-result-v1',intent},budget);
      await this.seal(key,intent);
    }

    const seal=await this.retainedResult(key);

    conflict(seal&&equal(seal.payload,payload)&&seal.key===intent.key,'missing result seal');
    await this.locked(key,async db=>{
      const r=(await db.query('select * from aa_calls where invocation=$1 and id=$2 for update',[key,call])).rows[0];

      conflict(r&&equal(r.intent.input,{version:'native-result-v1',intent}),'missing semantic result reservation');
      const settlement={kind:'local-result-sealed-v1',receipt:seal.receipt,actual:r.reserved,dimensions:'unknown-reserved'};

      if(r.settlement){conflict(equal(r.settlement,settlement),'result settlement conflict');

        return;}

      await db.query('update aa_calls set settlement=$3 where invocation=$1 and id=$2',[key,call,settlement]);
      await this.history(db,key,'local-result-settled', {call,settlement});
      await this.settle(db,key,'call-reconcile',{call},settlement);
    },true);

    return {receipt:seal.receipt};
  }
  /** Durable deny commits before validation/write; even an invalid or ambiguous attempt stays denied. */
  async seal(key: string, raw: unknown) {
    const row = await this.locked(key,async (db,row) => {
      await db.query('update aa_invocations set sealed=true where id=$1',[key]);
      await this.history(db,key,'seal-attempt',{});

      return row;
    },true);
    const intent = invocation.parse(row.intent), policy = this.config.roles[intent.role];

    conflict(policy && policy.principal === this.config.principal && policy.closure === intent.closure,'result policy revoked');
    const binding: ResultBinding = { invocation:key,session:intent.native.thread,occurrence:intent.phase,contextDigest:intent.context,schemaDigest:policy.schemaDigest };
    const service = new AgentResult(binding, {
      read: async () => this.locked(key,async (_db,r) => r.seal ?? undefined,true),
      write: async (record: SealedResult) => this.locked(key,async (db,r) => {
        conflict(!r.canceled,'canceled result');
        // Recheck retained execution, ignoring only this already-durable seal barrier.
        await this.current(db,{...r,sealed:false});

        if (r.seal) { conflict(equal(r.seal,record));

          return; }

        await db.query('update aa_invocations set seal=$2 where id=$1',[key,record]);
        await this.history(db,key,'sealed',record); await this.obligation(db,key,'result',record.receipt);
      },true),
    }, payload => policy.schema.parse(payload),new AbortController().signal);

    return service.submit(raw);
  }
  /** Rotation is committed before processing. Failure affects only this item; no unbounded worker. */
  async due(limit: number) {
    conflict(Number.isInteger(limit) && limit > 0 && limit <= 100,'invalid due bound');

    return this.store.transaction(async db => (await db.query(`with selected as (
      select o.id from aa_obligations o join aa_invocations i on i.id=o.invocation join gg_goals g on g.id=i.goal
      where o.workspace=$1 and g.actor=$3 and i.principal=$4 and exists(select 1 from jsonb_array_elements($5::jsonb) p where p->>'role'=i.intent->>'role' and p->>'closure'=i.intent->>'closure') and not o.done and o.due<=clock_timestamp() order by o.checked,o.due,o.id limit $2 for update of o skip locked)
      update aa_obligations o set checked=nextval('aa_rotation'),due=clock_timestamp()+interval '100 milliseconds'
      from selected s where o.id=s.id returning o.*`,[this.config.workspace,limit,this.config.actor,this.config.principal,JSON.stringify(Object.entries(this.config.roles).filter(([,p])=>p.principal===this.config.principal).map(([role,p])=>({role,closure:p.closure})))])).rows);
  }
  /** Finite typed application-only handler. Unwired boundaries stay due, never run caller closures. */
  async consumeDue(limit:number) {
    const items=await this.due(limit); const result:{id:string;state:'settled'|'retained';error?:string;retentionError?:string}[]=[];

    for(const item of items) {
      try {
        // Snapshot is detached and cannot confer mutation authority. Observation
        // completes (or aborts) before acquiring any application lock/client.
        const evidence=!['native-input','result'].includes(item.kind)
          ? await this.observe(signal=>this.adapters.consumption?.(structuredClone({id:item.id,invocation:item.invocation,kind:item.kind,intent:item.intent}),signal) ?? Promise.resolve(undefined)) : undefined;

        await this.locked(item.invocation,async(db,row)=>{
          const retained=(await db.query('select * from aa_obligations where id=$1 and invocation=$2 for update',[item.id,row.id])).rows[0];

          conflict(retained && retained.kind===item.kind && equal(retained.intent,item.intent),'changed obligation intent');

          if(retained.done) return;

          if(item.kind==='native-input') {
            const owner=(await db.query('select invocation from aa_native_identity where invocation=$1 and not retired',[row.id])).rows[0];

            conflict(owner,'missing native reservation');
            await this.settle(db,row.id,item.kind,item.intent,{kind:'application-native-mapping-retained',native:row.intent.native});
          } else if(item.kind==='result') {
            conflict(row.seal && equal(row.seal.receipt,item.intent),'missing retained result');
            await this.settle(db,row.id,item.kind,item.intent,{kind:'application-result-retained',receipt:item.intent});
          } else {
            conflict(evidence && evidence.id===item.id && evidence.invocation===row.id && evidence.kind===item.kind && equal(evidence.intent,item.intent) && evidence.state==='consumed' && id.safeParse(evidence.receivingIdentity).success,'boundary observer/receiving consumption required: '+item.kind);
            await this.current(db,row);
            // Native-start/call settlement has its own stronger exact-permit protocol.
            conflict(!['native-start','effect-reconcile','call-reconcile'].includes(item.kind),'typed boundary reconciliation required');
            await this.settle(db,row.id,item.kind,item.intent,evidence);
          }
        },true);
        result.push({id:item.id,state:'settled'});
      } catch(error) {
        try { await this.failed(item.invocation,item.id,error instanceof Error?error:new Error(String(error))); }
        catch(retentionError) {
          // Rotation was already committed: item remains discoverable even if
          // error storage fails. Surface both failures, never stop the pass.
          result.push({id:item.id,state:'retained',error:String(error),retentionError:String(retentionError)});
          continue;
        }

        result.push({id:item.id,state:'retained'});
      }
    }

    return result;
  }
  async failed(key: string, obligation: string, error: Error) {
    return this.locked(key,async db => { await db.query('update aa_obligations set error=$3 where id=$1 and invocation=$2',[obligation,key,String(error).slice(0,2000)]); },true);
  }
}
