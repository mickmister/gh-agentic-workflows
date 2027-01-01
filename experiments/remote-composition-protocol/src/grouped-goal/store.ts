import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { decodeRecord, encodeRecord, type ConditionalRecords } from '../../../../packages/workflow-tools/src/admission.ts';
import type { ResultAuthority } from './evidence.js';
import { digest, equal, goalStart, validateGraph, validatePlan, qualifiedResultSchema, type ExecutionScope, type Catalog, type Graph, type PlanView, type Proposal, type QualifiedResult, type Start, type Unit } from './contracts.js';

export type Pass = { goal: string; key: string; expected: number; wake: number; view: PlanView };
export type Dispatch = { goal: string; id: string; binding: string; unit: Unit; state: 'pending' | 'attempted' | 'attached' | 'qualified' };
/** Dedicated namespace on the actual pg driver. All application handlers use this store. */
export class GoalStore {
  constructor(readonly pool: pg.Pool, readonly catalog: Catalog) {}
  async migrate() {
    await this.pool.query(`
      create table if not exists gg_goals(id text primary key, actor text not null, intent text not null, start jsonb not null, graph jsonb not null,
        revision integer not null default 0, wake integer not null default 1, handled integer not null default 0, plan jsonb);
      create table if not exists gg_passes(goal text references gg_goals(id), key text, expected integer not null, wake integer not null, accepted jsonb, primary key(goal,key));
      create table if not exists gg_units(goal text references gg_goals(id), id text, binding text unique not null, unit jsonb not null,
        state text not null default 'pending', result jsonb, primary key(goal,id));
      create table if not exists gg_bindings(workspace text, task text, revision text not null, goal text not null, unit text not null, primary key(workspace,task));
      create table if not exists gg_operations(goal text, key text, intent text not null, result jsonb not null, primary key(goal,key));
      create table if not exists gg_executions(binding text primary key references gg_units(binding), scope jsonb not null);
      create table if not exists gg_planner_feedback(pass text, round integer, feedback jsonb not null, primary key(pass,round));
      create table if not exists gg_authority(id text primary key, version integer not null, value jsonb not null);
    `);
  }
  async transaction<T>(run: (db: pg.PoolClient) => Promise<T>) {
    const db = await this.pool.connect();

    try { await db.query('begin'); const result = await run(db);

      await db.query('commit');

      return result; }
    catch (e) { await db.query('rollback');

      throw e; } finally { db.release(); }
  }
  async start(actor: string, raw: unknown, graph: Graph) {
    const start = goalStart.parse(raw);

    graph = validateGraph(start, graph);
    const id = digest([actor, start.workspace, start.key]), intent = digest(start);

    await this.pool.query('insert into gg_goals(id,actor,intent,start,graph) values($1,$2,$3,$4,$5) on conflict do nothing', [id, actor, intent, start, graph]);
    const old = (await this.pool.query('select intent from gg_goals where id=$1', [id])).rows[0];

    if (old.intent !== intent) throw Error('goal operation key conflict');

    return { id };
  }
  async inspect(goal: string, actor: string, db: pg.Pool | pg.PoolClient = this.pool): Promise<PlanView> {
    const row = (await db.query('select * from gg_goals where id=$1 and actor=$2', [goal, actor])).rows[0];

    if (!row) throw Error('unauthorized goal');

    const units = (await db.query('select id,binding,unit,state,result from gg_units where goal=$1 order by id', [goal])).rows;

    return { goal, revision: row.revision, start: row.start, graph: row.graph, plan: row.plan, units };
  }
  /** Retained before model work; repeat uses the same invocation key after process death. */
  async openPass(goal: string, actor: string): Promise<Pass> {
    return this.transaction(async db => {
      const row = (await db.query('select * from gg_goals where id=$1 and actor=$2 for update', [goal, actor])).rows[0];

      if (!row) throw Error('unauthorized goal');

      const key = digest([goal, row.revision, row.wake]);

      await db.query('insert into gg_passes(goal,key,expected,wake) values($1,$2,$3,$4) on conflict do nothing', [goal, key, row.revision, row.wake]);

      return { goal, key, expected: row.revision, wake: row.wake, view: await this.inspect(goal, actor, db) };
    });
  }
  async accept(actor: string, pass: Pass, raw: unknown): Promise<{ kind: 'accepted'; revision: number } | { kind: 'revision-conflict' }> {
    return this.transaction(async db => {
      const row = (await db.query('select * from gg_goals where id=$1 and actor=$2 for update', [pass.goal, actor])).rows[0];

      if (!row) throw Error('unauthorized goal');

      const retained = (await db.query('select * from gg_passes where goal=$1 and key=$2', [pass.goal, pass.key])).rows[0];

      if (!retained || retained.expected !== pass.expected || retained.wake !== pass.wake) throw Error('foreign pass');

      const intent = digest(raw), op = (await db.query('select * from gg_operations where goal=$1 and key=$2', [pass.goal, pass.key])).rows[0];

      if (op) { if (op.intent !== intent) throw Error('plan operation key conflict');

        return op.result; }

      if (row.revision !== pass.expected || row.wake !== pass.wake) return { kind: 'revision-conflict' };

      const view = await this.inspect(pass.goal, actor, db), plan = validatePlan(view, raw, this.catalog);

      for (const unit of plan.units) {
        for (const task of unit.tasks) {
          await db.query('insert into gg_bindings values($1,$2,$3,$4,$5) on conflict do nothing', [view.start.workspace, task.id, task.revision, pass.goal, unit.id]);
          const binding = (await db.query('select * from gg_bindings where workspace=$1 and task=$2', [view.start.workspace, task.id])).rows[0];

          if (binding.goal !== pass.goal || binding.unit !== unit.id || binding.revision !== task.revision) throw Error('overlapping active task binding');
        }

        await db.query('insert into gg_units(goal,id,binding,unit) values($1,$2,$3,$4) on conflict do nothing',
          [pass.goal, unit.id, digest([pass.goal, unit.id]), unit]);
      }

      const result = { kind: 'accepted' as const, revision: row.revision + 1 };

      await db.query('update gg_goals set revision=$2, plan=$3, handled=$4 where id=$1', [pass.goal, result.revision, plan, pass.wake]);
      await db.query('update gg_passes set accepted=$3 where goal=$1 and key=$2', [pass.goal, pass.key, plan]);
      await db.query('insert into gg_operations values($1,$2,$3,$4)', [pass.goal, pass.key, intent, result]);

      return result;
    });
  }
  async due(limit: number): Promise<{ goal: string; actor: string }[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw Error('invalid recovery bound');

    return (await this.pool.query(`select id as goal,actor from gg_goals where wake>handled order by id limit $1`, [limit])).rows;
  }
  async dispatches(goal: string, actor: string): Promise<Dispatch[]> {
    const view = await this.inspect(goal, actor), qualified = new Set(view.units.filter(u => u.result).map(u => u.id));

    return view.units.filter(u => u.state !== 'qualified' && u.unit.requires.every(d => qualified.has(d))).map(u => ({ goal, ...u }));
  }
  async markAttempted(dispatch: Dispatch) {
    return this.transaction(async db => {
      const g = (await db.query('select * from gg_goals where id=$1 for update', [dispatch.goal])).rows[0];

      if (!g) throw Error('foreign dispatch');

      const view = await this.inspect(dispatch.goal, g.actor, db), row = view.units.find(u => u.binding === dispatch.binding);

      if (!row || !equal(row.unit, dispatch.unit) || row.id !== dispatch.id) throw Error('foreign dispatch binding');

      this.assertReady(view, row.unit);

      if (row.state !== 'pending') return false;

      const scope: ExecutionScope = { goal: view.goal, actor: g.actor, workspace: view.start.workspace, binding: row.binding,
        authority: digest({ plan: view.plan, graph: view.graph, unit: row.unit }), generation: view.revision };

      await db.query('insert into gg_executions values($1,$2)', [row.binding, scope]);
      await db.query("update gg_units set state='attempted' where binding=$1", [row.binding]);

      return true;
    });
  }
  private assertReady(view: PlanView, unit: Unit) {
    if (!unit.requires.every(id => view.units.some(u => u.id === id && u.state === 'qualified' && u.result))) throw Error('blocked prerequisites');
  }
  /** Immutable admission lineage survives only unchanged retained plans/bindings. No generation takeover or uncertain replay. */
  async execution(goal: string, actor: string, unit: Unit, db: pg.Pool | pg.PoolClient = this.pool): Promise<ExecutionScope> {
    const view = await this.inspect(goal, actor, db), row = view.units.find(u => u.id === unit.id);

    if (!row || !equal(row.unit, unit)) throw Error('foreign feature binding');

    this.assertReady(view, unit);
    const admission = (await db.query('select scope from gg_executions where binding=$1', [row.binding])).rows[0]?.scope as ExecutionScope | undefined;

    if (!admission || row.state === 'pending') throw Error('execution admission required');

    const history = (await db.query('select accepted from gg_passes where goal=$1 and expected=$2 and accepted is not null', [goal, admission.generation - 1])).rows;

    if (admission.goal !== goal || admission.actor !== actor || admission.workspace !== view.start.workspace || admission.binding !== row.binding
      || admission.generation > view.revision || !history.some(h => digest({ plan: h.accepted, graph: view.graph, unit }) === admission.authority)
      || !view.plan?.units.some(u => equal(u, unit))) throw Error('stale execution authority lineage');

    return admission;
  }
  /** Trusted revision integration: only an actually accepted later pass may advance the
   * same immutable unit. Application boundary must fence old executors in this transaction.
   * Effect uncertainty remains retained separately and is never cleared by this method. */
  async advanceExecution(goal:string,actor:string,unit:Unit,db:pg.PoolClient):Promise<ExecutionScope> {
    const g=(await db.query('select * from gg_goals where id=$1 and actor=$2 for update',[goal,actor])).rows[0];

    if(!g) throw Error('foreign goal');

    const old=await this.execution(goal,actor,unit,db);

    if(g.revision<=old.generation) throw Error('accepted repair revision required');

    const accepted=(await db.query('select accepted from gg_passes where goal=$1 and expected=$2 and accepted is not null',[goal,g.revision-1])).rows;

    if(!accepted.some(p=>equal(p.accepted,g.plan)) || !g.plan.units.some((u:Unit)=>equal(u,unit))) throw Error('repair lineage mismatch');

    const scope:ExecutionScope={...old,generation:g.revision,authority:digest({plan:g.plan,graph:g.graph,unit})};

    await db.query('create table if not exists gg_execution_history(binding text not null,generation integer not null,scope jsonb not null,primary key(binding,generation))');

    for(const s of [old,scope]) {
      await db.query('insert into gg_execution_history values($1,$2,$3) on conflict do nothing',[s.binding,s.generation,s]);
      const retained=(await db.query('select scope from gg_execution_history where binding=$1 and generation=$2',[s.binding,s.generation])).rows[0];

      if(!equal(retained.scope,s)) throw Error('repair history conflict');
    }

    await db.query('update gg_executions set scope=$2 where binding=$1',[old.binding,scope]);

    return scope;
  }
  async attached(binding: string) { await this.pool.query("update gg_units set state='attached' where binding=$1 and state='attempted'", [binding]); }
  /** Called only after the result authority has verified retained invocation and source/check/review facts. */
  async retainQualified(actor: string, goal: string, raw: QualifiedResult, authority: ResultAuthority) {
    const result = qualifiedResultSchema.parse(raw);
    const unit = (await this.inspect(goal, actor)).units.find(u => u.id === result.unit)?.unit;

    if (!unit) throw Error('result authority mismatch');

    const scope = await this.execution(goal, actor, unit);

    if (!equal(scope, result.scope) || !equal(await authority.qualify(unit, result, scope, result.round), result)) throw Error('result authority mismatch');

    return this.transaction(async db => {
      const g = (await db.query('select * from gg_goals where id=$1 and actor=$2 for update', [goal, actor])).rows[0];

      if (!g) throw Error('unauthorized goal');

      const row = (await db.query('select * from gg_units where goal=$1 and id=$2 for update', [goal, result.unit])).rows[0];

      if (!row || !equal(row.unit.tasks, result.tasks) || !equal(g.graph.source, result.source)) throw Error('stale/foreign result coverage');

      if (!equal(await this.execution(goal, actor, unit, db), result.scope)) throw Error('stale result admission');

      if (row.result) { if (!equal(row.result, result)) throw Error('conflicting qualified result');

        return; }

      await db.query("update gg_units set result=$3,state='qualified' where goal=$1 and id=$2", [goal, result.unit, result]);
      // A result and its wake are one commit, not an after-completion callback.
      await db.query('update gg_goals set wake=wake+1 where id=$1', [goal]);
    });
  }
  /** Same production AdmissionAuthority records, persisted via native PG CAS. */
  records(db: pg.Pool | pg.PoolClient = this.pool): ConditionalRecords {
    return {
      read: async id => { const row = (await db.query('select * from gg_authority where id=$1', [id])).rows[0];

        return row ? { version: String(row.version), value: decodeRecord(JSON.stringify(row.value)) } : null; },
      replace: async (id, version, value) => {
        const valid = decodeRecord(encodeRecord(value));
        const result = version === null
          ? await db.query('insert into gg_authority values($1,1,$2) on conflict do nothing returning *', [id, valid])
          : await db.query('update gg_authority set version=version+1,value=$3 where id=$1 and version=$2 returning *', [id, Number(version), valid]);
        const row = result.rows[0];

        return row ? { version: String(row.version), value: decodeRecord(JSON.stringify(row.value)) } : null;
      },
    };
  }
}
