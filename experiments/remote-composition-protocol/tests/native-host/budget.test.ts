import {test,expect,afterAll} from 'vitest';
import {fixture,pool,closeSupport} from './support.js';
import {ApplicationAuthority} from '../../src/grouped-goal/application-authority/authority.js';

afterAll(closeSupport);
test('omitted aggregate persists policy while invocation and unknown usage remain charged',async()=>{
  const f=await fixture(false),permit=await f.permit();
  const amount={calls:40,tokens:10000,cost:10000,wall:10000};

  await f.authority.reserveCall(permit,'bounded-call',{request:'fixed'},amount);
  const unknown=new ApplicationAuthority(f.authority.store,f.config,{...f.adapters,usage:async ref=>ref==='unknown-receipt'?{invocation:f.key,call:'bounded-call',input:{request:'fixed'},provider:'fixture',state:'unknown',dimensions:{tokens:{state:'unknown'},cost:{state:'unknown'},wall:{state:'unknown'}}}:undefined});

  await unknown.reconcileCall(f.key,'bounded-call','unknown-receipt');
  await expect(f.authority.reserveCall(permit,'overflow',{}, {calls:1,tokens:0,cost:0,wall:0})).rejects.toThrow(/invocation budget exhausted/);
  const row=(await pool.query('select charged,settlement from aa_calls where invocation=$1',[f.key])).rows[0];

  expect(row.charged).toEqual(amount);expect(row.settlement).toBeNull();
  expect((await pool.query('select budget_limit from aa_goal_budgets where goal=$1',[f.goal])).rows[0].budget_limit).toEqual({version:1,mode:'omitted'});
  const explicit=new ApplicationAuthority(f.authority.store,{...f.config,goalBudget:amount},f.adapters);

  await expect(explicit.admit(f.intent)).rejects.toThrow(/goal budget policy conflict/);
});
test('omitting configuration cannot downgrade an already explicit shared bound at admission or dispatch',async()=>{
  const f=await fixture(),permit=await f.permit();const {goalBudget,...config}=f.config;
  const omitted=new ApplicationAuthority(f.authority.store,config,f.adapters);

  await expect(omitted.admit(f.intent)).rejects.toThrow(/goal budget policy conflict/);
  await expect(omitted.reserveCall(permit,'downgrade',{}, {calls:1,tokens:1,cost:1,wall:1})).rejects.toThrow(/goal budget policy conflict/);
});
