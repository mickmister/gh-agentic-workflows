import { S3Client } from '@aws-sdk/client-s3';
import { S3Backend } from '@backloghq/opslog-s3';
import * as engine from '../vendor/backlog/dist/engine/index.js';
import { catalog } from './workflows.js';
import { writeFile } from 'node:fs/promises';

const client=new S3Client({endpoint:process.env.MODEL_S3_URL,region:'us-east-1',forcePathStyle:true,credentials:{accessKeyId:process.env.MODEL_S3_USER!,secretAccessKey:process.env.MODEL_S3_PASSWORD!}});
const backend=new S3Backend({bucket:process.env.MODEL_BUCKET!,prefix:'goal',client});
const config={dataDir:process.cwd()+'/metadata',backend,agentId:`fixture-${process.pid}`,namespace:'tasks'};
const [op,id]=process.argv.slice(2);

try {
  await engine.ensureSetup(config);

  if(op==='plan') {
  // Scripted planner has ALL fixture catalog entries and notes. No inference.
  if(catalog.length!==3||catalog.some(x=>!x.notes))throw Error('incomplete catalog');

  const ids:Record<string,string>={};

  for(const name of ['A','B','C','D']) {
   const depends=name==='C'?[ids.A]:name==='D'?[ids.B,ids.C]:[];
   const answer=await engine.addTask(config,name,{project:'owned-native-goal',...(depends.length?{depends:depends.join(',')}:{})});
   const uuid=answer.match(/[0-9a-f]{8}-[0-9a-f-]{27,}/)?.[0];

      if(!uuid)throw Error('no created task UUID');

      ids[name]=uuid;
   await engine.taskCommand(config,uuid,'annotate',[JSON.stringify({workflow:'feature@v1',source:{scope:`fixture/${name}`,revision:'fixture-v1'},notes:`Scripted ${name}; qualified:true is fixture judgment, not source development proof.`})]);
  }
  } else if(op==='done') await engine.taskCommand(config,id,'done');
  else if(op==='reopen') await engine.modifyTask(config,id,{status:'pending',end:''});
  else if(op!=='read')throw Error('unknown operation');

  const tasks=await engine.exportTasks(config,'');

  await writeFile(process.env.MODEL_BACKLOG_OUTPUT!,JSON.stringify({pid:process.pid,cwd:process.cwd(),home:process.env.HOME,op,tasks,catalog},null,2));
  console.log(JSON.stringify({kind:'backlog',pid:process.pid,op,count:tasks.length}));
} finally {await engine.shutdown();await backend.shutdown();client.destroy();}
