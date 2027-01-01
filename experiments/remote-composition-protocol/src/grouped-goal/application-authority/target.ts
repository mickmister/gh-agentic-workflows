import pg from 'pg';
import { z } from 'zod';
import { digest, equal, id } from '../contracts.js';
import { ApplicationAuthority, type Permit, type Budget } from './authority.js';

const mutation = z.strictObject({ target: id, expected: z.number().int().nonnegative().safe(), value: z.string().max(10000) });

export type TargetMutation = z.infer<typeof mutation>;

const assert = (v: unknown, text: string) => { if (!v) throw Error(text); };

/** Concrete bounded effect domain, not a source/native/provider gateway. Its own pool
 * accepts mutations under the same app goal/receiver locks as cancel/revoke. Never
 * substitute this proof for a remote target's actual fencing integration.
 */
export class PostgresTarget {
  constructor(readonly authority: ApplicationAuthority, readonly pool: pg.Pool, readonly allowedTargets: readonly string[], private readonly operationBudget:Budget) {
    for(const value of Object.values(operationBudget)) assert(Number.isSafeInteger(value) && value>0,'trusted positive operation bound required');
    this.operationBudget=Object.freeze({...operationBudget});
  }
  async migrate() {
    const db = await this.pool.connect();

    try {
      await db.query('begin');
      await db.query("select pg_advisory_xact_lock(hashtextextended('aa_target_migration_v2',0))");
      await db.query(`create table if not exists aa_target_values(workspace text not null,target text not null,version integer not null,value text not null,primary key(workspace,target));
        create table if not exists aa_target_observations(workspace text not null,effect text primary key,intent jsonb not null,result jsonb not null,at timestamptz not null default clock_timestamp());`);
      await db.query('commit');
    } catch (e) { await db.query('rollback');

      throw e; } finally { db.release(); }
  }
  /** Service derives both semantic slot and overlap domain; toolCallId is absent. */
  private semantic(key: string, raw: TargetMutation) {
    const intent = mutation.parse(raw);

    assert(this.allowedTargets.includes(intent.target),'target outside constructor scope');
    const domain = digest(['pg-target',intent.target]), slot = digest(['replace',intent.target,intent.expected]);

    return { intent,domain,slot,effect:digest([this.authority.config.workspace,key,slot]) };
  }
  async attempt(permit: Permit, raw: TargetMutation) {
    const s = this.semantic(permit.invocation,raw);

    // Reserve before any receiving boundary; unknown usage never refunds.
    await this.authority.reserveCall(permit,'effect:'+s.effect,s.intent,this.operationBudget);
    await this.authority.locked(permit.invocation,async db => {
      await this.authority.checkPermit(db,permit);
      await db.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[this.authority.config.workspace+s.domain]);
      const old = (await db.query('select * from aa_effects where id=$1',[s.effect])).rows[0];

      if (old) { assert(equal(old.intent,s.intent),'semantic intent conflict');

        return; }

      const overlap = (await db.query("select id from aa_effects where workspace=$1 and domain=$2 and state in ('attempted','unknown')",[this.authority.config.workspace,s.domain])).rows;

      assert(!overlap.length,'unresolved overlap');
      await db.query("insert into aa_effects values($1,$2,$3,$4,$5,$6,'attempted',null)",[this.authority.config.workspace,s.effect,permit.invocation,s.domain,s.slot,s.intent]);
      await this.authority.history(db,permit.invocation,'effect-attempted',s);
      await this.authority.obligation(db,permit.invocation,'effect-reconcile',{ effect:s.effect });
    });

    return s.effect;
  }
  /** Actual acceptance/mutation in a separate connection. No caller execute closure. */
  async accept(permit: Permit, raw: TargetMutation) {
    const s = this.semantic(permit.invocation,raw), db = await this.pool.connect();

    try {
      await db.query('begin');
      const hint = (await db.query('select goal from aa_invocations where workspace=$1 and id=$2',[this.authority.config.workspace,permit.invocation])).rows[0];

      assert(hint,'foreign invocation');
      await db.query('select id from gg_goals where id=$1 for update',[hint.goal]);
      const row = (await db.query('select * from aa_invocations where workspace=$1 and id=$2 for update',[this.authority.config.workspace,permit.invocation])).rows[0];
      // Saved facts can be read after cancellation, but never authorize new mutation.
      const old = (await db.query('select * from aa_target_observations where workspace=$1 and effect=$2',[this.authority.config.workspace,s.effect])).rows[0];

      if (old) { assert(equal(old.intent,s.intent),'receiving intent conflict'); await db.query('commit');

        return old.result; }

      assert(row && row.principal === this.authority.config.principal && !row.canceled && !row.sealed,'receiving cancel/seal/principal barrier');
      await this.authority.validateBoundary(db,row);
      const view = await this.authority.store.inspect(row.goal,this.authority.config.actor,db);
      const unit = view.units.find(u => u.binding === row.binding)?.unit;

      assert(unit,'missing source lineage');
      const scope = await this.authority.store.execution(row.goal,this.authority.config.actor,unit!,db);

      assert(scope.generation === row.generation && scope.workspace === this.authority.config.workspace,'stale receiving lineage');
      const role = this.authority.config.roles[row.intent.role];

      assert(role && role.principal === row.principal && role.closure === row.intent.closure,'receiving policy revoked');
      await this.authority.checkPermit(db,permit);
      await db.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[this.authority.config.workspace+s.domain]);
      const effect = (await db.query('select * from aa_effects where workspace=$1 and id=$2 for update',[this.authority.config.workspace,s.effect])).rows[0];

      assert(effect && equal(effect.intent,s.intent) && ['attempted','unknown'].includes(effect.state),'attempt required');
      const reserved = (await db.query('select id from aa_calls where invocation=$1 and id=$2',[permit.invocation,'effect:'+s.effect])).rows[0];

      assert(reserved,'pre-call budget required');
      const overlap = (await db.query("select id from aa_effects where workspace=$1 and domain=$2 and id<>$3 and state in ('attempted','unknown')",[this.authority.config.workspace,s.domain,s.effect])).rows;

      assert(!overlap.length,'receiving overlap');
      const target = (await db.query('select * from aa_target_values where workspace=$1 and target=$2 for update',[this.authority.config.workspace,s.intent.target])).rows[0];
      const version = target?.version ?? 0;
      const result = version === s.intent.expected ? { state:'applied',version:version+1,value:s.intent.value } : { state:'rejected',version };

      if (result.state === 'applied') await db.query('insert into aa_target_values values($1,$2,$3,$4) on conflict(workspace,target) do update set version=$3,value=$4',[this.authority.config.workspace,s.intent.target,result.version,s.intent.value]);

      await db.query('insert into aa_target_observations(workspace,effect,intent,result) values($1,$2,$3,$4)',[this.authority.config.workspace,s.effect,s.intent,result]);
      await db.query('commit');

      return result;
    } catch(e) { await db.query('rollback');

      throw e; } finally { db.release(); }
  }
  /** Positive receiving-domain nonapplication. This terminal dedup record races under exactly
   * the acceptance locks, so a late old accept returns known-unsent and cannot mutate. */
  async preventAcceptance(key:string,raw:TargetMutation) {
    const s=this.semantic(key,raw),db=await this.pool.connect();

    try {
      await db.query('begin');
      const hint=(await db.query('select goal from aa_invocations where id=$1 and workspace=$2',[key,this.authority.config.workspace])).rows[0];

      assert(hint,'foreign invocation');
      assert((await db.query('select id from gg_goals where id=$1 and actor=$2 for update',[hint.goal,this.authority.config.actor])).rowCount,'foreign goal');
      const row=(await db.query('select * from aa_invocations where id=$1 for update',[key])).rows[0];
      const role=this.authority.config.roles[row.intent.role];

      assert(row.principal===this.authority.config.principal && role?.principal===row.principal && role.closure===row.intent.closure,'foreign receiving role');
      await db.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[this.authority.config.workspace+s.domain]);
      const effect=(await db.query('select * from aa_effects where id=$1 for update',[s.effect])).rows[0];

      assert(effect && equal(effect.intent,s.intent),'foreign effect');
      const old=(await db.query('select * from aa_target_observations where effect=$1',[s.effect])).rows[0];

      if(old) {assert(equal(old.intent,s.intent),'observation conflict');await db.query('commit');

        return old.result;}

      const result={state:'known-unsent',reason:'receiving-domain-terminal-denial'};

      await db.query('insert into aa_target_observations(workspace,effect,intent,result) values($1,$2,$3,$4)',[this.authority.config.workspace,s.effect,s.intent,result]);
      await db.query('commit');

      return result;
    } catch(error) {await db.query('rollback');

      throw error;} finally {db.release();}
  }
  /** Read-only destination facts settle application state; absence is UNKNOWN, not unsent. */
  async reconcile(key: string, raw: TargetMutation) {
    const s = this.semantic(key,raw);

    return this.authority.locked(key,async db => {
      const observation = (await db.query('select * from aa_target_observations where workspace=$1 and effect=$2',[this.authority.config.workspace,s.effect])).rows[0];
      const effect = (await db.query('select * from aa_effects where workspace=$1 and id=$2 for update',[this.authority.config.workspace,s.effect])).rows[0];

      assert(effect && equal(effect.intent,s.intent),'foreign effect');

      if (observation) assert(equal(observation.intent,s.intent),'receiving observation conflict');

      if (effect.result) { assert(observation && equal(effect.result,observation.result),'result conflict');

        return effect.result; }

      const state = observation?.result.state ?? 'unknown';

      await db.query('update aa_effects set state=$2,result=$3 where id=$1',[s.effect,state,observation?.result ?? null]);
      await this.authority.history(db,key,'effect-observed',{effect:s.effect,state});

      if (observation) {
        const settlement={kind:'receiving-observation',effect:s.effect,result:observation.result};
        const obligation=digest([key,'effect-reconcile',{effect:s.effect}]);

        await db.query("update aa_obligations set done=true where id=$1 and invocation=$2",[obligation,key]);
        await this.authority.history(db,key,'obligation-settled',{id:obligation,evidence:settlement});
        // This receiving service proves boundary completion, not provider usage. Keep all dimensions charged.
        const call=(await db.query('select * from aa_calls where invocation=$1 and id=$2 for update',[key,'effect:'+s.effect])).rows[0];

        assert(call && equal(call.intent.input,s.intent),'receiving call mismatch');

        if(call.settlement) assert(equal(call.settlement,settlement),'receiving settlement conflict');
        else {
          await db.query('update aa_calls set settlement=$3 where invocation=$1 and id=$2',[key,'effect:'+s.effect,settlement]);
          await this.authority.history(db,key,'budget-settled',{call:'effect:'+s.effect,settlement});
          const callObligation=digest([key,'call-reconcile',{call:'effect:'+s.effect}]);

          await db.query('update aa_obligations set done=true where id=$1 and invocation=$2',[callObligation,key]);
          await this.authority.history(db,key,'obligation-settled',{id:callObligation,evidence:settlement});
        }

        await this.authority.obligation(db,key,'tool-result',{effect:s.effect,result:observation.result});
      }

      return observation?.result ?? { state:'unknown' };
    },true);
  }
}
