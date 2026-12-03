import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {materializeWorkflowResources} from './workflow-resources.ts';
test('declared opaque leaf is consumed by actual pinned Spec Kit shell execution',async()=>{
  const root=await mkdtemp(join(process.env.HOME!,'resource-native-'));
  try {
    await materializeWorkflowResources(root,[{path:'workflows/probe/message.txt',text:'DISTINCTIVE_PINNED_RESOURCE_6743'}]);
    await writeFile(join(root,'workflow.yml'),`schema_version: '1.0'
workflow: {id: resource-witness, name: Resource witness, version: 0.1.0}
steps:
  - id: consume
    type: shell
    run: cat workflows/probe/message.txt > consumed.txt
`);
    const {stdout}=await promisify(execFile)(resolve('../qrspi-spec-kit/.venv/bin/specify'),['workflow','run',join(root,'workflow.yml'),'--json'],{cwd:root,timeout:20000,maxBuffer:1000000});
    assert.equal(JSON.parse(stdout).status,'completed');
    assert.equal(await readFile(join(root,'consumed.txt'),'utf8'),'DISTINCTIVE_PINNED_RESOURCE_6743');
    await assert.rejects(materializeWorkflowResources(root,[{path:'../escape.txt',text:'bad'}]),/path/i);
  } finally {await rm(root,{recursive:true,force:true});}
});
