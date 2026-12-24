import pg from 'pg';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { GoalStore } from '../../src/grouped-goal/store.js';
import { digest } from '../../src/grouped-goal/contracts.js';
import { ApplicationAuthority } from '../../src/grouped-goal/application-authority/authority.js';

const config = JSON.parse(process.env.APP_TRUSTED_CONFIG!);

config.roles.implementer.schema = z.strictObject({done:z.literal(true)});
const pool = new pg.Pool({connectionString:process.env.NATIVE_PG_URL});

try {
  const descriptor=JSON.parse(process.env.APP_DESCRIPTOR!);
  const authority = new ApplicationAuthority(new GoalStore(pool,{revision:'unused',workflows:[]}),config,{legacyClear:async()=>true,occurrence:async(_unit,generation,phase,turn,role)=>generation===1 && phase==='implement:0' && turn==='0' && role==='implementer'?{phase,turn,role,context:digest('context'),repair:0,resources:descriptor.resources,descriptor}:undefined});
  const proof = {reservation:randomUUID(),boot:randomUUID(),nonce:randomUUID()+randomUUID()};
  const key=process.env.APP_INVOCATION!;

  await authority.reserve(key,proof,descriptor);
  const permit=await authority.confirm(key,proof,randomUUID());

  console.log(JSON.stringify({key,permit:permit.permit,fence:permit.fence,state:'confirmed',nativeStarted:false}));
} finally { await pool.end(); }
