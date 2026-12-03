import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,copyFile} from 'node:fs/promises';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
test('actual npm packed exports work in clean consumer and browser bundle excludes Node bindings',async()=>{
  const dir=await mkdtemp(join(process.env.HOME,'telemetry-consumer-'));
  const root=new URL('../',import.meta.url).pathname;
  try {
    const [pack]=JSON.parse(execFileSync('npm',['pack','--json','--pack-destination',dir],{cwd:root,encoding:'utf8'}));
    assert.ok(pack.files.some(f=>f.path==='dist/index.js'));assert.ok(!pack.files.some(f=>f.path.startsWith('src/')));
    await writeFile(join(dir,'package.json'),JSON.stringify({type:'module',private:true}));
    execFileSync('npm',['install','--ignore-scripts','--no-audit','--no-fund',join(dir,pack.filename)],{cwd:dir,stdio:'pipe'});
    await writeFile(join(dir,'consumer.mjs'),`import {createQueryService} from '@mickmister/workflow-telemetry';
import {definitions,invoke} from '@mickmister/workflow-telemetry/definitions';
import {createProducerBinding} from '@mickmister/workflow-telemetry/node';
if(definitions[0].name!=='workflow_telemetry_query'||typeof invoke!=='function'||typeof createQueryService!=='function'||typeof createProducerBinding!=='function')throw Error('exports');`);
    execFileSync(process.execPath,['consumer.mjs'],{cwd:dir,stdio:'pipe'});
    await writeFile(join(dir,'consumer.ts'),"import {createQueryService,type Manifest} from '@mickmister/workflow-telemetry'; import {definitions} from '@mickmister/workflow-telemetry/definitions'; import {createProducerBinding} from '@mickmister/workflow-telemetry/node'; export {createQueryService,definitions,createProducerBinding}; export type {Manifest};");
    execFileSync(process.execPath,[createRequire(import.meta.url).resolve('typescript/bin/tsc'),'--noEmit','--strict','--skipLibCheck','--target','ES2022','--module','NodeNext','--moduleResolution','NodeNext','consumer.ts'],{cwd:dir,stdio:'pipe'});
    const built=await build({stdin:{contents:"export * from '@mickmister/workflow-telemetry';",resolveDir:dir},bundle:true,platform:'browser',format:'esm',write:false,metafile:true});
    assert.ok(!Object.keys(built.metafile.inputs).some(p=>p.endsWith('/dist/node.js')||p.includes('hyparquet-writer')));
    // Exercise packed bytes, not source, through the same maintained query tests.
    for(const file of ['telemetry.test.mjs']) {
      let text=await readFile(join(root,'test',file),'utf8');
      text=text.replaceAll("'../dist/node.js'","'@mickmister/workflow-telemetry/node'").replaceAll("'../dist/index.js'","'@mickmister/workflow-telemetry'").replaceAll("'../dist/definitions.js'","'@mickmister/workflow-telemetry/definitions'");
      await writeFile(join(dir,file),text);execFileSync(process.execPath,['--test',file],{cwd:dir,stdio:'pipe'});
    }
  } finally {await rm(dir,{recursive:true,force:true});}
});
