import { createServer } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { drizzle as pgDrizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { createDrizzlePostgresWorkflowStore } from '@tanstack/workflow-store-drizzle-postgres';

const pool=process.env.MODEL_PG_URL ? new pg.Pool({connectionString:process.env.MODEL_PG_URL}) : undefined;
const lite=pool ? undefined : new PGlite(process.env.MODEL_DB!);
const db: {query:(sql:string,args?:any[])=>Promise<any>;close:()=>Promise<void>} = pool
  ? {query:(sql,args)=>pool.query(sql,args),close:()=>pool.end()}
  : {query:(sql,args)=>lite!.query(sql,args),close:()=>lite!.close()};
const store = createDrizzlePostgresWorkflowStore({ db: pool ? pgDrizzle(pool) : drizzle(lite!) });

await store.ensureSchema();
await db.query(`create table if not exists composition_calls (id text primary key, parent text not null, call_key text not null, ref text not null, input jsonb not null, outcome jsonb);`);
// Actual PostgreSQL when configured; otherwise one PGlite owner. Workflow replay stays in jobs.
const server = createServer(async (req,res) => {
  try {
  let text='';

    for await(const chunk of req) text+=chunk; const a=JSON.parse(text||'{}'); let value:unknown;

  if(req.url==='/store') value=await (store as any)[a.method](...a.args);
  else if(req.url==='/admit') {
   await db.query(`insert into composition_calls(id,parent,call_key,ref,input) values ($1,$2,$3,$4,$5) on conflict do nothing`,[a.id,a.parent,a.key,a.ref,JSON.stringify(a.input)]);
   const row=(await db.query('select * from composition_calls where id=$1',[a.id])).rows[0];

   if(row.ref!==a.ref || !isDeepStrictEqual(row.input,a.input) || row.parent!==a.parent || row.call_key!==a.key) throw Error('immutable call conflict');

      value=row;
  } else if(req.url==='/result') {
   await db.query('update composition_calls set outcome=$2 where id=$1 and outcome is null',[a.id,JSON.stringify(a.outcome)]);
   value=(await db.query('select * from composition_calls where id=$1',[a.id])).rows[0];
  } else if(req.url==='/calls') value=(await db.query('select * from composition_calls order by id')).rows;
  else throw Error('unknown route');

  res.setHeader('content-type','application/json'); res.end(JSON.stringify({value}));
  } catch(e) {res.statusCode=500;res.end(JSON.stringify({error:String(e)}));}
});

server.listen(Number(process.env.MODEL_PORT),'127.0.0.1',()=>console.log(JSON.stringify({kind:'store-server',pid:process.pid,port:process.env.MODEL_PORT})));
for(const sig of ['SIGTERM','SIGINT'] as const) process.on(sig,()=>server.close(async()=>{await db.close();process.exit(0)}));
