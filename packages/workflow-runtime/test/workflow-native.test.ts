import { test } from 'node:test';
import { parse } from 'yaml';
import { authorizeNativeGraph } from '../src/workflow-native-graph.ts';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, copyFile, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { digest, validateRequest } from '../src/execution-contract.ts';
import { nativeConfiguration } from '../src/workflow-native.ts';
import { prepare, executePrepared } from '../src/spec-kit-executor.ts';

const exec=promisify(execFile);

test('locked Spec Kit/Pi native configurations load distinct skills and enforce direct and codemode MCP ceilings', {timeout:120000}, async()=>{
  const root=await mkdtemp(join(homedir(),'native-config-'));
  const old={...process.env};
  let quiet=false;

  let arrived:()=>void=()=>{};

  const calls:any[]=[]; const mcpCalls:string[]=[];
  const server=createServer(async(req,res)=>{
    let raw='';

    for await(const chunk of req) raw+=chunk;

    if(!raw) {res.writeHead(405).end();

      return;}

    const body=JSON.parse(raw);

    if(req.url==='/mcp') {
      if(body.method==='notifications/initialized') {res.writeHead(202).end();

        return;}

      let result:any={};

      if(body.method==='initialize') result={protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'catalog',version:'1'}};

      if(body.method==='tools/list') result={tools:['lookup','summarize','publish'].map(name=>({name,description:name,inputSchema:{type:'object',properties:{}}}))};

      if(body.method==='tools/call') {mcpCalls.push(body.params.name);result={content:[{type:'text',text:'CATALOG_RESULT'}]};}

      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:body.id,result}));

      return;
    }

    calls.push(body);

    if(quiet) {arrived();

      return;}

    const prior=body.messages.filter((m:any)=>m.role==='tool');
    const full=JSON.stringify(body.messages);
    const skills=[...new Set(full.match(/\/[^"\s<>]*\/skills\/[a-f0-9]+\/(?:SKILL|root-skill)\.md/g) ?? [])];
    const selected=full.includes('PINNED_beta_PROMPT')?'summarize':'lookup';
    const toolCalls=prior.length===0 ? [
      ...skills.flatMap(path=>[{name:'read',arguments:JSON.stringify({path})}, {name:'read',arguments:JSON.stringify({path:join(dirname(path),'references/details.md')})}]),
      {name:'read',arguments:JSON.stringify({path:join(root,'checkout','prompt.md')})},
      {name:'read',arguments:JSON.stringify({path:join(root,'checkout','.pi/skills/root-skill.md')})},
      {name:'read',arguments:JSON.stringify({path:skills[0] ? join(dirname(skills[0]),'../../models.json') : '/etc/passwd'})},
      {name:'read',arguments:JSON.stringify({path:'/etc/passwd'})},
      {name:'codemode',arguments:JSON.stringify({code:`text(await tools.mcp__catalog__${selected}({})); const found=await searchTools('publish'); text(found.some(t=>t.name==='mcp__catalog__publish')?'FORBIDDEN_DISCOVERED':'SEARCH_FILTERED'); text((await describeTool('mcp__catalog__publish'))?'FORBIDDEN_DESCRIBED':'DESCRIPTION_FILTERED'); try { await tools.mcp__catalog__publish({}); } catch(e) {text('FORBIDDEN_DENIED');}`})},
      {name:'mcp__catalog__'+selected,arguments:'{}'},
      {name:'tool_search',arguments:JSON.stringify({query:'publish'})},
      {name:'mcp__catalog__publish',arguments:'{}'},
      {name:'bash',arguments:JSON.stringify({command:'echo FORBIDDEN'})},
    ] : [];
    const delta=toolCalls.length ? {role:'assistant',tool_calls:toolCalls.map((f,i)=>({index:i,id:'call-'+i,type:'function',function:f}))} : {role:'assistant',content:full.includes('investigator')?'DISTINCTIVE_PRIVATE_FINDING_729':'Native synthetic completion'};

    res.writeHead(200,{'content-type':'text/event-stream'});
    res.write('data: '+JSON.stringify({id:'native',object:'chat.completion.chunk',model:'fixture-model',choices:[{index:0,delta,finish_reason:null}]})+'\n\n');
    res.end('data: '+JSON.stringify({id:'native',object:'chat.completion.chunk',choices:[{index:0,delta:{},finish_reason:toolCalls.length?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}})+'\n\ndata: [DONE]\n\n');
  });

  await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));
  const url=`http://127.0.0.1:${(server.address() as any).port}`;

  try {
    Object.assign(process.env,{INFERENCE_BASE_URL:url+'/v1',INFERENCE_API_KEY:'synthetic',WORKFLOW_MODEL:'fixture-model'});
    const checkout=join(root,'checkout');

    await mkdir(checkout);
    const git=async(args:string[])=>(await exec('git',args,{cwd:checkout})).stdout.trim();
    const mcpPins:string[]=[];

    for(const name of ['alpha','beta']) {
      const dir=join(checkout,'agents',name);

      await mkdir(dir,{recursive:true});
      for(const f of ['settings.json','SKILL.md','prompt.md','workflow.yml']) await copyFile(new URL(`../../../tests/conformance/fixtures/native/${name}/${f}`,import.meta.url),join(dir,f));
      const mcp=JSON.parse(await readFile(new URL(`../../../tests/conformance/fixtures/native/${name}/mcp.json`,import.meta.url),'utf8'));

      mcp.mcpServers.catalog.url=url+'/mcp';mcpPins.push(digest(mcp));
      await writeFile(join(dir,'mcp.json'),JSON.stringify(mcp));
    }

    // Derived only in the disposable Git fixture: permanent alpha/beta fixtures
    // remain exercised unchanged. Root resources and dotted fanout/step IDs must
    // reach the real pinned engine through the same public CLI.
    for(const f of ['settings.json','SKILL.md','prompt.md','workflow.yml','mcp.json']) {
      const content=(await readFile(join(checkout,'agents','alpha',f),'utf8'))
        .replaceAll('agents/alpha/','').replaceAll('alpha','root')
        .replace('id: team','id: team.v1').replaceAll('inspect','inspect.v1');

      await writeFile(join(checkout,f),content);
    }

    const skillText=(name:string)=>`---\nname: ${name}\ndescription: Native production ${name}.\n---\nRETAINED_${name}\nRead references/details.md.\n`;

    // More default skills than the legacy explicit-list limit, with no graph
    // enumeration. Both native roles must receive the same reviewed defaults.
    await mkdir(join(checkout,'.pi/skills/references'),{recursive:true});
    await writeFile(join(checkout,'.pi/skills/root-skill.md'),skillText('root-markdown'));
    await writeFile(join(checkout,'.pi/skills/references/details.md'),'PINNED_SUPPORT');

    for(let i=0;i<16;i++) {
      await mkdir(join(checkout,`.agents/skills/repo-${i}/references`),{recursive:true});
      await writeFile(join(checkout,`.agents/skills/repo-${i}/SKILL.md`),skillText(`repo-${i}`));
      await writeFile(join(checkout,`.agents/skills/repo-${i}/references/details.md`),'PINNED_SUPPORT');
    }

    const graph=parse(await readFile(join(checkout,'workflow.yml'),'utf8'));
    const deployment:any={version:1,global:{include:['skills/global/SKILL.md']},sets:{common:['skills/shared/SKILL.md']},roles:{'root-reader':{sets:['common'],include:['skills/reader/SKILL.md']},'root-skeptic':{sets:['common'],exclude:['global']}}};
    const extra=[{path:'agent-workflows/skills.json',content:JSON.stringify(deployment)}];

    for(const name of ['global','shared','reader']) {
      extra.push({path:`skills/${name}/SKILL.md`,content:skillText(name)},{path:`skills/${name}/references/details.md`,content:'PINNED_SUPPORT'});
    }

    for(const file of extra) { await mkdir(dirname(join(checkout,file.path)),{recursive:true}); await writeFile(join(checkout,file.path),file.content); graph['x-portable'].files.push(file.path); }

    await writeFile(join(checkout,'workflow.yml'),(await import('yaml')).stringify(graph));
    await git(['init','-q']);await git(['add','.']);await git(['-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','fixture']);
    await writeFile(join(checkout,'.pi/skills/root-skill.md'),'DIRTY_SKILL');
    await writeFile(join(checkout,'.pi/skills/references/details.md'),'DIRTY_SUPPORT');
    const commit=await git(['rev-parse','HEAD']);
    const binding={repository:'owner/repo',checkout,workspace:{handle:'native',ref:'one'},capabilities:['pi-native'],native:{tools:['read','codemode','tool_search','mcp__catalog__lookup','mcp__catalog__summarize'],mcpDigests:mcpPins}};

    for(const name of ['alpha','beta','root']) {
      const request=validateRequest({schemaVersion:1,requestId:name,mode:'workflow',workflow:{repository:'owner/repo',commit,path:name==='root'?'workflow.yml':`agents/${name}/workflow.yml`},inputs:{},sources:[],workspace:binding.workspace,policy:{capabilities:['pi-native'],timeoutSeconds:40}});
      const prepared=await prepare(request,binding);

      await assert.rejects(prepare(request,{...binding,native:{...binding.native,tools:[]}}),/ceiling/);
      await assert.rejects(prepare(request,{...binding,native:{...binding.native,mcpDigests:[]}}),/digest/);

      if(name==='root') {
        assert.equal(prepared.graph.steps[0].id,'team.v1');
        assert.equal(prepared.graph.steps[0].step.id,'inspect.v1');
        assert.deepEqual(nativeConfiguration(prepared.graph['x-portable'].native['inspect.v1'],prepared.files,binding.native).skills,['SKILL.md']);
      }

      await writeFile(name==='root'?join(checkout,'prompt.md'):join(checkout,'agents',name,'prompt.md'),'DIRTY');
      const before=calls.length;

      // Neither dirty prompts nor inherited project/user resource declarations
      // may change explicit pinned selection.
      await mkdir(join(root,'.agents/skills/inherited'),{recursive:true});
      await writeFile(join(root,'.agents/skills/inherited/SKILL.md'),'---\nname: inherited\ndescription: UNAUTHORIZED_SKILL\n---\n');
      await writeFile(join(root,'AGENTS.md'),'UNAUTHORIZED_ANCESTOR');
      const config=join(root,'binding.json'), input=join(root,'request.json');

      await writeFile(config,JSON.stringify(binding));await writeFile(input,JSON.stringify(request));
      const launched=JSON.parse((await exec(process.execPath,['--experimental-strip-types',new URL('../src/workflow-cli.ts',import.meta.url).pathname,'run','--request',input,'--config',config,'--state-dir',join(root,'state'),'--runtime','local','--wait','--json'],{env:process.env})).stdout);
      const result=launched.evidence;
      const execution=result.evidence.directory;

      assert.equal(result.state,'completed',await readFile(join(execution,'engine-output.json'),'utf8'));
      const executed=parse(await readFile(join(execution,'workflow.yml'),'utf8'));

      assert.deepEqual(executed.steps,prepared.graph.steps,'native control flow, prompts and models must not be compiled or rewritten');
      const sessions=await readdir(join(execution,'pi-sessions'));

      assert.equal(sessions.length,2);
      const roles: string[]=await Promise.all(sessions.map(async id=>JSON.parse(await readFile(join(execution,'pi-sessions',id,'identity.json'),'utf8')).role));

      assert.deepEqual(roles.sort(),name==='beta'?['author','investigator']:[name+'-reader',name+'-skeptic']);

      for(const id of sessions) {
        const dir=join(execution,'pi-sessions',id);
        const loaded=JSON.parse(await readFile(join(dir,'native-resources.json'),'utf8'));

        assert.equal(loaded.source.commit,commit);
        const identity=JSON.parse(await readFile(join(dir,'identity.json'),'utf8'));
        const expected=[name,'root-markdown',...Array.from({length:16},(_,i)=>`repo-${i}`),...(name==='root' ? identity.role==='root-reader' ? ['global','reader','shared'] : ['shared'] : [])].sort();

        assert.deepEqual(loaded.skills.map((s:any)=>s.name).sort(),expected);
        assert.deepEqual(loaded.skillManifest.skills.map((s:any)=>s.name).sort(),expected);
        assert.equal(loaded.skillManifest.role,identity.role);
        assert(loaded.skillManifest.skills.every((s:any)=>s.identities.every((f:any)=>/^[a-f0-9]{64}$/.test(f.sha256))));
        assert(loaded.skillManifest.skills.some((s:any)=>s.origin.includes('repository:owner/repo:.pi/skills/root-skill.md'))); assert.equal(loaded.cwd,'.'); assert.deepEqual(loaded.contextFiles,[]);
        const transcript=await readFile(join(dir,'session.jsonl'),'utf8');

        assert(transcript.includes('FULL_'+name+'_SKILL'),transcript);
        assert(transcript.includes('CATALOG_RESULT'),transcript);
        assert(transcript.includes('RETAINED_root-markdown'));
        assert(transcript.includes('PINNED_SUPPORT'));
        assert(transcript.includes('Read outside pinned snapshot and effective retained skills'));
        assert(!transcript.includes('DIRTY_SUPPORT')); assert(!transcript.includes('DIRTY_SKILL'));
        const audit=(await readFile(join(dir,'tool-audit.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));

        assert(audit.some(t=>t.tool==='mcp__catalog__'+(name==='beta'?'summarize':'lookup') && t.parent && !t.error),'authorized MCP must actually execute nested in codemode');
        assert(audit.some(t=>t.tool==='bash' && t.error));
        assert(audit.some(t=>t.tool==='mcp__catalog__publish' && t.error));
        assert(transcript.includes('FORBIDDEN_DENIED')); assert(transcript.includes('SEARCH_FILTERED'));assert(transcript.includes('DESCRIPTION_FILTERED'));const results=transcript.split('\n').filter(Boolean).map(l=>JSON.parse(l)).filter(r=>r.type==='message' && r.message?.role==='toolResult').map(r=>r.message.content);
        const outputs=JSON.stringify(results);

        assert(!outputs.includes('FORBIDDEN_DISCOVERED'));assert(!outputs.includes('FORBIDDEN_DESCRIBED')); assert(outputs.includes('SEARCH_FILTERED'));assert(outputs.includes('DESCRIPTION_FILTERED')); assert(transcript.includes('publish'));assert(transcript.includes('not found') || transcript.includes('Unknown tool'));
      }

      assert.equal(calls.length-before,4);
      const messages=JSON.stringify(calls.slice(before));

      assert(messages.includes('PINNED_'+name+'_PROMPT')); assert(!messages.includes('DIRTY')); assert(!messages.includes('UNAUTHORIZED_')); assert(!messages.includes('DIRTY_SKILL')); assert(!messages.includes('DIRTY_SUPPORT'));

      if(name==='beta') assert(JSON.stringify(calls.slice(before).filter(c=>JSON.stringify(c.messages).includes('Synthesize'))).includes('DISTINCTIVE_PRIVATE_FINDING_729'));

      const homes=sessions.map(id=>join(execution,'pi-sessions',id));

      assert.equal(new Set(homes).size,2);
    }

    // Cancellation after native MCP initialization and first provider arrival.
    quiet=true;
    const request=validateRequest({schemaVersion:1,requestId:'cancel',mode:'workflow',workflow:{repository:'owner/repo',commit,path:'agents/alpha/workflow.yml'},inputs:{},sources:[],workspace:binding.workspace,policy:{capabilities:['pi-native'],timeoutSeconds:40}});
    const prepared=await prepare(request,binding), controller=new AbortController();
    const arrival=new Promise<void>(ok=>arrived=ok), execution=join(root,'canceled');
    const pending=executePrepared(prepared,execution,controller.signal);

    await Promise.race([arrival,new Promise<never>((_,fail)=>setTimeout(()=>fail(Error('native startup timeout')),20000).unref())]);
    const owned:number[]=[];

    const visit=async(pid:number):Promise<void>=>{owned.push(pid);const children=(await readFile('/proc/'+pid+'/task/'+pid+'/children','utf8').catch(()=>'' )).trim().split(/\s+/).filter(Boolean).map(Number);

      for(const p of children) await visit(p);};

    for(const id of await readdir(join(execution,'pi-sessions'))) {
      const identity=JSON.parse(await readFile(join(execution,'pi-sessions',id,'identity.json'),'utf8'));

      await visit(identity.launcherPid);
    }

    for(const pid of owned) {
      const vars=await readFile('/proc/'+pid+'/environ','utf8').catch(()=>'');

      assert(!/(?:^|\0)(?:GITHUB_TOKEN|AWS_SECRET_ACCESS_KEY|WORKFLOW_TOOL_TOKEN)=/.test(vars));
    }

    controller.abort('native interruption');
    assert.equal((await pending).state,'canceled');

    const settled=async(pid:number)=> {const stat=await readFile('/proc/'+pid+'/stat','utf8').catch(()=>'');

      return !stat || /\) Z /.test(stat);};

    for(let i=0;i<100 && !(await Promise.all(owned.map(settled))).every(Boolean);i++) await new Promise(ok=>setTimeout(ok,20));
    assert((await Promise.all(owned.map(settled))).every(Boolean),'owned native descendants must settle');
    assert.equal(mcpCalls.length,6); assert.equal(mcpCalls.filter(t=>t==='lookup').length,4);assert.equal(mcpCalls.filter(t=>t==='summarize').length,2);
  } finally {
    process.env=old;server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()));
    await rm(root,{recursive:true,force:true});
  }
});

test('native selection rejects escaped, undeclared and executable project resources before launch',()=>{
  const files=[{path:'agents/settings.json',content:JSON.stringify({skills:['SKILL.md'],defaultTools:['read']})},{path:'agents/SKILL.md',content:'skill'}];
  const authority={tools:['read'],mcpDigests:[]};
  const step={cwd:'.',config:'agents/settings.json'};

  assert.equal(nativeConfiguration(step,files,authority).skills[0],'agents/SKILL.md');
  assert.deepEqual(nativeConfiguration({cwd:'.',config:'settings.json'},files.map(f=>({...f,path:f.path.replace('agents/','')})),authority).skills,['SKILL.md']);
  assert.throws(()=>nativeConfiguration(step,[{...files[0],content:JSON.stringify({skills:['NOT-SKILL.md'],defaultTools:['read']})},{path:'agents/NOT-SKILL.md',content:'skill'}],authority),/explicit SKILL/);
  for(const patch of [{cwd:'../escape'},{cwd:'missing'},{config:'../outside'},{config:'undeclared'}]) assert.throws(()=>nativeConfiguration({...step,...patch},files,authority));
  assert.throws(()=>nativeConfiguration(step,[...files,{path:'.pi/settings.json',content:'{}'}],authority),/trust boundary/);
  assert.doesNotThrow(()=>nativeConfiguration(step,[...files,{path:'.pi/skills/root.md',content:'skill'}],authority));
  assert.throws(()=>nativeConfiguration(step,[...files,{path:'.pi/skills/pkg/.pi/settings.json',content:'{}'}],authority),/trust boundary/);
  const resources=[...files,{path:'agent-workflows/skills.json',content:JSON.stringify({version:1,global:{include:['skills/global/SKILL.md']}})},{path:'skills/global/SKILL.md',content:'skill'},{path:'skills/global/reference.md',content:'reference'},{path:'editor.json',content:JSON.stringify({skills:[],defaultTools:['native_edit']})}];
  const editAuthority={tools:['read','native_edit'],mcpDigests:[],writePaths:['skills/global/reference.md']};

  assert.throws(()=>nativeConfiguration({cwd:'.',config:'editor.json',writable:['skills/global/reference.md']},resources,editAuthority),/Cannot edit deployment skill/);
  assert.throws(()=>nativeConfiguration(step,[{...files[0],content:JSON.stringify({skills:['../../outside'],defaultTools:['read']})},files[1]],authority));
  assert.throws(()=>nativeConfiguration(step,[{...files[0],content:JSON.stringify({skills:['SKILL.md'],defaultTools:['bash']})},files[1]],{...authority,tools:['bash']}),/ceiling/);
});

test('common CLI rejects native resource collisions and directory prefixes before execution writes', {timeout:60000}, async()=>{
  const root=await mkdtemp(join(homedir(),'native-collisions-'));

  try {
    const checkout=join(root,'checkout');

    await mkdir(checkout);
    const git=async(args:string[])=>(await exec('git',args,{cwd:checkout})).stdout.trim();
    const reserved=['capability-entry','native-config.json','workflow.yml','inputs.json','engine-output.json','pi-entry','.specify','pi','pi-sessions'];
    // Each scenario has its own subtree in Git so exact files and descendant
    // files can coexist as test cases without conflicting in the fixture tree.
    const cases=reserved.flatMap((name,i)=>[name,name+'/settings.json'].map((resource,j)=>({resource,source:`cases/${i}-${j}`})));

    for(const {resource,source} of cases) {
      const dir=join(checkout,source);

      await mkdir(dirname(join(dir,resource)),{recursive:true});
      await writeFile(join(dir,resource),JSON.stringify({skills:[],defaultTools:['read']}));
      await writeFile(join(dir,'prompt.md'),'Pinned prompt');
      await writeFile(join(dir,'graph.yml'),`schema_version: '1.0'
workflow: {id: collision, name: Collision, version: 0.1.0}
x-portable: {inputs: [], files: [${resource}, prompt.md]}
steps:
  - {id: inspect.v1, type: capability, adapter: pi-native, role: reader, cwd: ., file: prompt.md, config: ${resource}}
`);
    }

    await git(['init','-q']); await git(['add','.']);
    await git(['-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','collision fixtures']);
    const binding={repository:'owner/repo',checkout,workspace:{handle:'native',ref:'one'},capabilities:['pi-native'],native:{tools:['read'],mcpDigests:[]}};
    const config=join(root,'binding.json'), input=join(root,'request.json'), state=join(root,'state');

    await writeFile(config,JSON.stringify(binding));

    for(const {resource,source} of cases) {
      // Address a pinned subtree as the source root; all resource names are
      // valid regular Git blobs, not missing-file or malformed-path failures.
      const tree=await git(['rev-parse',`HEAD:${source}`]);
      const commit=await git(['-c','user.name=Test','-c','user.email=test@example.invalid','commit-tree',tree,'-m','pinned collision source']);
      const request=validateRequest({schemaVersion:1,requestId:source,mode:'workflow',workflow:{repository:'owner/repo',commit,path:'graph.yml'},inputs:{},sources:[],workspace:binding.workspace,policy:{capabilities:['pi-native'],timeoutSeconds:30}});
      const message='Graph resource conflicts with reserved execution path: '+resource;

      await assert.rejects(prepare(request,binding),(error:Error)=>error.message===message);
      await writeFile(input,JSON.stringify(request));

      for(const command of ['validate','run']) {
        const args=['--experimental-strip-types',new URL('../src/workflow-cli.ts',import.meta.url).pathname,command,'--request',input,'--config',config,'--json'];

        if(command==='run') args.push('--state-dir',state,'--runtime','local','--wait');

        await assert.rejects(exec(process.execPath,args),(error:any)=>{
          assert.equal(error.code,1);
          assert.deepEqual(JSON.parse(error.stdout),{schemaVersion:1,error:{code:'INVALID_OR_UNSUPPORTED',message}});

          return true;
        });
        assert(!(await readdir(root)).includes('state'),'preflight must reject before state, engine, or resource materialization');
      }
    }
  } finally { await rm(root,{recursive:true,force:true}); }
});


test('native authorization rejects arbitrary executable steps and undeclared selection without scheduling expressions',()=>{
  const graph=(step:any)=>({'x-portable':{native:{}},steps:[step]});

  for(const step of [
    {id:'escape',type:'shell',run:'env',strict:true,timeout:10},
    {id:'delegate',type:'workflow'},
    {id:'unbound',type:'prompt',integration:'pi',prompt:'@native:missing:reader\nInspect',capture:true,capture_max_bytes:16384,timeout:10},
    {id:'invalid-loop',type:'while',condition:true,max_iterations:0,steps:[]}
  ]) assert.throws(()=>authorizeNativeGraph(graph(step),[],['pi-native','execute-tests']));
  assert.doesNotThrow(()=>authorizeNativeGraph(graph({id:'author-loop',type:'do-while',condition:'{{ inputs.more }}',max_iterations:2,steps:[]}),[],[]));
  assert.doesNotThrow(()=>authorizeNativeGraph(graph({id:'author-long-loop',type:'while',condition:true,max_iterations:100,steps:[]}),[],[]));
});

test('native test helper and loop acceptance execute in Spec Kit without inference credentials',async()=>{
  const root=await mkdtemp(join(homedir(),'native-helper-'));

  try {
    const graph={schema_version:'1.0',workflow:{id:'local-acceptance',name:'Local acceptance',version:'0.1.0'},inputs:{},'x-portable':{inputs:[],files:['check.mjs'],native:{}},steps:[{
      id:'retry',type:'do-while',condition:'{{ steps.check.output.data.retry }}',max_iterations:3,steps:[{
        id:'check',type:'shell',strict:true,output_format:'json',timeout:10,run:'"$WORKFLOW_CAPABILITY" test check.mjs'
      }]
    }]};
    // Node's test output is TAP, not JSON: helpers own acceptance and a malformed
    // declared output format must fail, rather than becoming host approval.
    const files=[{path:'check.mjs',content:"import {writeFileSync} from 'node:fs'; if(process.env.INFERENCE_API_KEY) throw Error('credential leak'); writeFileSync('helper-executed','clean'); throw Error('workflow-owned rejection');"}];

    authorizeNativeGraph(graph,files,['execute-tests']);
    const request=validateRequest({schemaVersion:1,requestId:'helper',mode:'workflow',workflow:{repository:'owner/repo',commit:'a'.repeat(40),path:'workflow.yml'},inputs:{},sources:[],workspace:{handle:'local',ref:'one'},policy:{capabilities:['execute-tests'],timeoutSeconds:20}});
    const result=await executePrepared({graph,files,request,definitionDigest:digest(graph),engine:(await import('../src/execution-contract.ts')).engine},join(root,'execution'));

    assert.equal(result.state,'failed');assert.equal(result.methodologyAcceptance,null);
    assert.equal(await readFile(join(root,'execution','helper-executed'),'utf8'),'clean');
    graph.steps[0].condition=false as any;
    delete (graph.steps[0].steps[0] as any).output_format;
    files[0].content="import {writeFileSync} from 'node:fs'; if(process.env.INFERENCE_API_KEY) throw Error('credential leak'); writeFileSync('helper-executed','accepted');";
    const accepted=await executePrepared({graph,files,request,definitionDigest:digest(graph),engine:result.engine},join(root,'accepted'));

    assert.equal(accepted.state,'completed');assert.equal(accepted.methodologyAcceptance,null);
    assert.equal(await readFile(join(root,'accepted','helper-executed'),'utf8'),'accepted');
  } finally {await rm(root,{recursive:true,force:true});}
});

test('native development edits only isolated authorized source; graph owns reviews/tests, inputs and models', {timeout:120000}, async()=>{
  const root=await mkdtemp(join(homedir(),'native-development-')), old={...process.env};
  const calls:any[]=[];
  let rejectEdit=false;
  let rejectingReviewer='';
  let reviewReply='REJECT';
  const server=createServer(async(req,res)=>{
    let raw='';

    for await(const part of req) raw+=part;
    const body=JSON.parse(raw);

    calls.push(body);
    const prior=body.messages.some((m:any)=>m.role==='tool');
    const edit=body.model==='implementation-model';
    const tools=prior?[]:edit?[
      {name:'native_edit',arguments:JSON.stringify({path:'agents/development/value.mjs',content:`export const value = ${rejectEdit?0:42};`})},
      {name:'native_edit',arguments:JSON.stringify({path:'agents/development/check.mjs',content:'bypass'})},
      {name:'native_edit',arguments:JSON.stringify({path:'../escape',content:'escape'})}
    ]:[{name:'read',arguments:JSON.stringify({path:'agents/development/value.mjs'})}];
    const delta=tools.length?{role:'assistant',tool_calls:tools.map((f,i)=>({index:i,id:'c'+i,type:'function',function:f}))}:{role:'assistant',content:edit?'Private synthetic development result':JSON.stringify(body.messages).includes('graph-assigned '+rejectingReviewer+',')?reviewReply:'APPROVE'};

    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end('data: '+JSON.stringify({id:'dev',object:'chat.completion.chunk',model:body.model,choices:[{index:0,delta,finish_reason:null}]})+'\n\ndata: '+JSON.stringify({id:'dev',object:'chat.completion.chunk',choices:[{index:0,delta:{},finish_reason:tools.length?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
  });

  await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));

  try {
    Object.assign(process.env,{INFERENCE_BASE_URL:`http://127.0.0.1:${(server.address() as any).port}/v1`,INFERENCE_API_KEY:'synthetic',WORKFLOW_MODEL:'different-default'});
    const checkout=join(root,'checkout'), dir=join(checkout,'agents/development');

    await mkdir(dir,{recursive:true});
    for(const f of ['workflow.yml','editor.json','reader.json','value.mjs','check.mjs','reject.mjs']) await copyFile(new URL('../../../tests/conformance/fixtures/native/development/'+f,import.meta.url),join(dir,f));
    const git=async(args:string[])=>(await exec('git',args,{cwd:checkout})).stdout.trim();

    await git(['init','-q']);await git(['add','.']);await git(['-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','development fixture']);
    const binding={repository:'owner/repo',checkout,workspace:{handle:'isolated',ref:'one'},capabilities:['pi-native','execute-tests'],native:{tools:['native_edit','read'],mcpDigests:[],writePaths:['agents/development/value.mjs']}};
    const request=validateRequest({schemaVersion:1,requestId:'develop',mode:'workflow',workflow:{repository:binding.repository,commit:await git(['rev-parse','HEAD']),path:'agents/development/workflow.yml'},inputs:{task:'return the distinctive value 42'},sources:[],workspace:binding.workspace,policy:{capabilities:binding.capabilities,timeoutSeconds:60}});
    const prepared=await prepare(request,binding);

    await assert.rejects(prepare(request,{...binding,native:{...binding.native,writePaths:[]}}),/edit exceeds/);
    const execution=join(root,'execution'), result=await executePrepared(prepared,execution);

    assert.equal(result.state,'completed',await readFile(join(execution,'engine-output.json'),'utf8'));
    assert.equal(result.methodologyAcceptance,null);
    assert.equal(await readFile(join(execution,'agents/development/value.mjs'),'utf8'),'export const value = 42;');
    assert.equal(await readFile(join(dir,'value.mjs'),'utf8'),'export const value = 0;\n','operator checkout remains unchanged');
    assert.deepEqual([...new Set(calls.map(c=>c.model as string))].sort(),['implementation-model','review-model']);
    assert(JSON.stringify(calls).includes('return the distinctive value 42'));
    const sessions=await readdir(join(execution,'pi-sessions'));

    assert.equal(sessions.length,4);
    const transcripts=await Promise.all(sessions.map(id=>readFile(join(execution,'pi-sessions',id,'session.jsonl'),'utf8')));

    assert(transcripts.filter(t=>t.includes('export const value = 42')).length===4);
    assert(transcripts.some(t=>t.includes('Source edit outside operator paths')));
    assert.equal(await readFile(join(execution,'agents/development/check.mjs'),'utf8'),await readFile(join(dir,'check.mjs'),'utf8'));

    // Tests still pass for the edited value. Each normally completed reviewer
    // can independently veto; missing/ambiguous verdicts also fail closed.
    for(const [role,reply] of [['correctness','REJECT'],['authority','REJECT'],['usability','REJECT'],['usability',''],['authority','APPROVE with reservations']]) {
      rejectingReviewer=role;reviewReply=reply;
      const denied=join(root,'review-denied-'+role+'-'+reply.length);
      const rejected=await executePrepared(prepared,denied);

      assert.equal(rejected.state,'failed',await readFile(join(denied,'engine-output.json'),'utf8'));
      assert.equal(rejected.methodologyAcceptance,null);
      assert.equal(await readFile(join(denied,'agents/development/value.mjs'),'utf8'),'export const value = 42;','passing edit retained despite review rejection');
      const run=JSON.parse(JSON.parse(await readFile(join(denied,'engine-output.json'),'utf8')).stdout).run_id;
      const state=JSON.parse(await readFile(join(denied,'.specify/workflows/runs',run,'state.json'),'utf8'));

      assert.equal(state.step_results.verify.status,'completed','tests passed before review veto');
      assert.equal(state.step_results.reject_reviews.status,'failed');
      assert(state.step_results.reject_reviews.output.stdout.includes('workflow-owned review rejection'));
    }

    rejectingReviewer='';
    rejectEdit=true;
    const rejected=await executePrepared(prepared,join(root,'rejected'));

    assert.equal(rejected.state,'failed');assert.equal(rejected.methodologyAcceptance,null);
    assert.equal(await readFile(join(root,'rejected','agents/development/value.mjs'),'utf8'),'export const value = 0;','rejected source retained');
  } finally {process.env=old;server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()));await rm(root,{recursive:true,force:true});}
});

test('native evidence-driven loop repeats, branches both ways and rejects bound exhaustion via graph-owned gate', async()=>{
  const root=await mkdtemp(join(homedir(),'native-retry-'));

  try {
    const graph:any={schema_version:'1.0',workflow:{id:'evidence-retry',name:'Evidence retry',version:'0.1.0'},inputs:{},'x-portable':{inputs:[],files:['attempt.mjs','gate.mjs','branch.mjs'],native:{}},steps:[
      {id:'retry',type:'do-while',condition:'{{ "RETRY" in steps.attempt.output.stdout }}',max_iterations:3,steps:[{id:'attempt',type:'shell',strict:true,timeout:10,run:'"$WORKFLOW_CAPABILITY" test attempt.mjs'}]},
      // oxlint-disable-next-line unicorn/no-thenable -- Spec Kit YAML uses a literal "then" branch, not a JavaScript thenable.
      {id:'decision',type:'if',condition:'{{ "ACCEPT" in steps.attempt.output.stdout }}',then:[{id:'pass',type:'shell',strict:true,timeout:10,run:'"$WORKFLOW_CAPABILITY" test gate.mjs'}],else:[{id:'reject',type:'shell',strict:true,timeout:10,run:'"$WORKFLOW_CAPABILITY" test branch.mjs'}]}
    ]};
    const files=[{path:'attempt.mjs',content:`import {readFileSync,writeFileSync} from 'node:fs'; let n=0;try{n=Number(readFileSync('count','utf8'));}catch{} writeFileSync('count',String(++n));console.log(n<2?'RETRY':'ACCEPT');`},{path:'gate.mjs',content:`import assert from 'node:assert/strict';import {readFileSync,writeFileSync} from 'node:fs';assert.equal(readFileSync('count','utf8'),'2');writeFileSync('accepted','yes');`},{path:'branch.mjs',content:`import {writeFileSync} from 'node:fs';writeFileSync('rejected','yes');throw Error('workflow-owned bound exhaustion');`}];
    const request=validateRequest({schemaVersion:1,requestId:'loop',mode:'workflow',workflow:{repository:'owner/repo',commit:'a'.repeat(40),path:'workflow.yml'},inputs:{},sources:[],workspace:{handle:'loop',ref:'one'},policy:{capabilities:['execute-tests'],timeoutSeconds:30}});

    authorizeNativeGraph(graph,files,request.policy.capabilities);
    const result=await executePrepared({graph,files,request,definitionDigest:digest(graph),engine:(await import('../src/execution-contract.ts')).engine},join(root,'success'));

    assert.equal(result.state,'completed',await readFile(join(root,'success','engine-output.json'),'utf8'));
    assert.equal(await readFile(join(root,'success','count'),'utf8'),'2');assert.equal(await readFile(join(root,'success','accepted'),'utf8'),'yes');
    files[0].content=files[0].content.replace("n<2?'RETRY':'ACCEPT'","'RETRY'");
    const rejected=await executePrepared({graph,files,request,definitionDigest:digest(graph),engine:result.engine},join(root,'exhausted'));

    assert.equal(rejected.state,'failed');assert.equal(rejected.methodologyAcceptance,null);
    assert.equal(await readFile(join(root,'exhausted','count'),'utf8'),'3');assert.equal(await readFile(join(root,'exhausted','rejected'),'utf8'),'yes');
  } finally {await rm(root,{recursive:true,force:true});}
});
