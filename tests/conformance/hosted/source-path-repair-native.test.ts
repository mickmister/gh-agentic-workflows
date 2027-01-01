import {test} from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {mkdir,mkdtemp,readFile,writeFile,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {runDevelopment} from "../../../agent-workflows/qrspi/helpers/development-run.ts";
import { Sources } from "../../../agent-workflows/qrspi/helpers/source-tasks.ts";
import {localGit} from "../../../packages/workflow-runtime/src/workspace-files.ts";
import {ExecutionEvidence} from "../../../agent-workflows/qrspi/helpers/execution-evidence.ts";

test("native implementer repairs a rejected path before sealing, then freezes an example for independent evaluation",{timeout:180000},async()=>{
  const home=await mkdtemp(join(tmpdir(),"path-repair-native-")),previous={...process.env};
  const root=join(home,"workspace"),app=join(root,"app");

  await mkdir(app,{recursive:true});
  localGit(app,["init","-q","-b","main"]);await writeFile(join(app,"README.md"),"fixture\n");localGit(app,["add","."]);
  localGit(app,["-c","user.name=Fixture","-c","user.email=fixture@example.com","commit","-qm","base"]);
  const base=localGit(app,["rev-parse","HEAD"]),saved=new Map<string,any>(),rounds=new Map<string,number>();
  const sources=new Sources(root,home,[{path:"app",repository:"owner/app",branch:"refs/heads/main",commit:base}],{} as any,true,"path-repair");
  const environment={summary:"No setup changes",declarationPaths:[],limitations:[],maintenance:{disposition:"unchanged",reason:"Uses fixture tooling"}};
  let failure:unknown;
  const server=createServer((req,res)=>{void(async()=>{
    let body="";

      for await(const chunk of req)body+=chunk;
    const payload=JSON.parse(body),text=payload.messages.map((m:any)=>typeof m.content==="string"?m.content:Array.isArray(m.content)?m.content.map((p:any)=>p.text??"").join("\n"):"").join("\n"),role=text.match(/Assigned role: (implementer|reviewer-[12]|tester)/)?.[1];

      assert(role);
    const round=rounds.get(role)??0;

      rounds.set(role,round+1);
    let tool:{name:string;args:any}|undefined;

    if(role==="implementer"){
      if(round===0)tool={name:"agent_result_submit",args:{key:"primary",payload:{summary:"First path declaration",paths:["ui/.env.local"],environment}}};
      else if(round===1){
        assert(text.includes("validationError")&&text.includes("ui/.env.local")&&text.includes("cannot be frozen"));
        assert(!saved.has("cycles/1/submissions/implementer.json"),"Rejected declaration must not seal a receipt");
        assert(!saved.has("cycles/1/candidate.json"));
        const cwd=sources.directory(sources.tasks[0]);

        assert.equal(localGit(cwd,["rev-parse","HEAD"]),base);assert.equal(localGit(cwd,["diff","--cached","--name-only"]),"");
        tool={name:"workspace_operation",args:{area:"files",operation:"write",args:{path:"ui/.env.example",content:"EXPO_PUBLIC_MOCK_AI=true\n"}}};
      }else if(round===2){
        assert(text.includes("written"),"The responsible agent retains task tools after validation rejection");
        tool={name:"agent_result_submit",args:{key:"primary",payload:{summary:"Repaired declaration and added source example",paths:["ui/.env.example"],environment}}};
      }else if(round===3){
        assert(text.includes("receipt"));
        tool={name:"workspace_operation",args:{area:"files",operation:"write",args:{path:"forbidden-after-receipt",content:"must not be written"}}};
      }else assert.equal(round,4,"Repair must stay in the original native task turn");
    }else if(role.startsWith("reviewer-")&&round===0){
      assert(text.includes("execute/run")&&!text.includes("Disclose that you did\nnot execute checks"));
      tool={name:"workspace_operation",args:{area:"execute",operation:"run",args:{argv:["bash","-lc",`set -eu; git log --oneline ${base}..HEAD; git diff ${base} HEAD -- ui/.env.example; git show HEAD:ui/.env.example`]}}};
    }else if(role.startsWith("reviewer-")&&round===1){
      assert(text.includes("EXPO_PUBLIC_MOCK_AI=true")&&text.includes("diff --git"),"Both reviewers can inspect real Git output through ordinary command execution");
      const candidate=text.match(/"candidate":"([a-f0-9]{40})"/)?.[1];

        assert(candidate);
      tool={name:"agent_result_submit",args:{key:"primary",payload:{candidate,approval:"approve",summary:`Independent ${role} inspected commits and source using Git CLI`,findings:[]}}};
    }else if(round===0){
      tool={name:"workspace_operation",args:{area:"files",operation:"read",args:{path:"ui/.env.example"}}};
    }else if(round===1){
      assert(text.includes("EXPO_PUBLIC_MOCK_AI"));
      const candidate=text.match(/"candidate":"([a-f0-9]{40})"/)?.[1];

        assert(candidate);
      tool={name:"agent_result_submit",args:{key:"primary",payload:{candidate,approval:"approve",summary:`Independent ${role} inspected the example`,findings:[]}}};
    }else assert.equal(round,2);

    const delta=tool?{role:"assistant",content:"",tool_calls:[{index:0,id:`${role}-${round}`,type:"function",function:{name:tool.name,arguments:JSON.stringify(tool.args)}}]}:{role:"assistant",content:"Finished"};

    res.writeHead(200,{"content-type":"text/event-stream"});
    res.end(`data: ${JSON.stringify({id:"fixture",choices:[{index:0,delta,finish_reason:tool?"tool_calls":"stop"}]})}\n\ndata: [DONE]\n\n`);
  })().catch(error=>{failure??=error;res.writeHead(500).end("Fixture assertion failed");});});

  await new Promise<void>(ok=>server.listen(0,"127.0.0.1",ok));
  const binding={workspace:"fixture",workspace_ref:"fixture",process:"path-repair",bead:"task-fixture"};
  const evidence=new ExecutionEvidence(binding,"1-1",async()=>{});

  try{
    Object.assign(process.env,{INFERENCE_BASE_URL:`http://127.0.0.1:${(server.address() as any).port}/v1`,INFERENCE_API_KEY:"fixture",WORKFLOW_MODEL:"test-model"});
    const state=await runDevelopment(home,{schemaVersion:1,process:"path-repair",bead:"task-fixture",member:"app",baseCommit:base,task:"Preserve a source configuration example",acceptanceCriteria:["An agent can repair rejected paths before sealing"],
      testCommands:[[process.execPath,"-e","if(!require('node:fs').readFileSync('ui/.env.example','utf8').includes('MOCK_AI'))process.exit(1)"]],publishCandidate:false},
      sources,binding,"1-1",evidence,async(key,value)=>{saved.set(key,structuredClone(value));},undefined,{read:async key=>saved.get(key),timeoutMs:120000});

    if(failure)throw failure;

    assert.equal(state.status,"accepted");assert.equal(state.cycle,1);assert.equal(state.evaluations.length,3);
    assert.deepEqual(saved.get("cycles/1/submissions/implementer.json").payload.paths,["ui/.env.example"]);
    const native=saved.get("cycles/1/native/implementer.json");

    assert.equal(native.session.nativeSessionIds.length,1);
    assert(!saved.has("cycles/1/result-pending/implementer.json"),"No submission-only follow-up was needed");
    const cwd=sources.directory(sources.tasks[0]);

    assert.equal(localGit(cwd,["show",`${state.candidate}:ui/.env.example`]),"EXPO_PUBLIC_MOCK_AI=true");
    await assert.rejects(readFile(join(cwd,"forbidden-after-receipt")),{code:"ENOENT"});
    assert.equal(rounds.get("implementer"),5);

    for(const role of ["reviewer-1","reviewer-2"]){
      assert.equal(rounds.get(role),3);
      assert.equal(localGit(sources.directory(sources.tasks.find(task=>task.id===`c1-${role}`)!),["rev-parse","HEAD"]),state.candidate);
    }
  }finally{server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()));await evidence.close();process.env=previous;await rm(home,{recursive:true,force:true});}
});
