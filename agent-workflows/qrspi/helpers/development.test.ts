import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { parse, stringify } from "yaml";
import { resolve, join } from "node:path";
import { developmentRequest, evaluation, resolveDevelopmentRequest, developmentEvaluators } from "./development.ts";
import { runDevelopment } from "./development-run.ts";
import { Sources } from "./source-tasks.ts";
import { localGit } from "../../../packages/workflow-runtime/src/workspace-files.ts";
import { ExecutionEvidence } from "./execution-evidence.ts";
import { inspectDevelopment } from "./development-inspect.ts";
import { digest } from "../../../packages/workflow-runtime/src/storage.ts";
import { developmentContext, developmentBinding } from "./development-context.ts";

test("standalone identity is tracker-free, strict and preserves exact historical bindings", () => {
  const seed = { schema_version: 2, workspace: "fixture", workspace_ref: `ws-${"a".repeat(32)}`, engagement: "personal" };
  const request = { schemaVersion: 2, process: "run-1", thread: "conversation-1", member: "app", baseCommit: "a".repeat(40), task: "Fix source", acceptanceCriteria: ["Checks pass"], publishCandidate: false };

  assert.deepEqual(developmentContext(seed, 2), seed);
  assert.deepEqual(developmentRequest(request), request);
  assert.deepEqual(developmentEvaluators(developmentRequest({ ...request, reviewers: 3 })), ["reviewer-1", "reviewer-2", "reviewer-3", "tester"]);
  assert.deepEqual(developmentEvaluators(developmentRequest(request)), ["reviewer-1", "reviewer-2", "tester"]);
  for (const reviewers of [0, 1, 4, "3", 2.5]) assert.throws(() => developmentRequest({ ...request, reviewers }));
  assert.equal("bead" in developmentBinding(seed, developmentRequest(request)), false);
  for (const field of ["bead", "testCommands", "setupCommands", "dolt_commit"]) assert.throws(() => developmentRequest({ ...request, [field]: "hidden" }));
  assert.throws(() => developmentContext({ ...seed, collection_id: "hidden" }, 2));
  assert.throws(() => developmentContext({ ...seed, schema_version: 1 }, 2));
  const old = { workspace: "fixture", workspace_ref: seed.workspace_ref, process: "old", bead: "task-old" };

  assert.equal(digest(developmentBinding(seed, { schemaVersion: 1, process: "old", bead: "task-old" })), digest(old));
  assert.notEqual(digest(developmentBinding(seed, developmentRequest(request))), digest(developmentBinding(seed, developmentRequest({ ...request, thread: "other" }))));
});

test("evaluation is explicit, role-attributed and bound to the exact candidate", () => {
  const candidate = "a".repeat(40), good = { candidate, approval: "approve", summary: "Inspected candidate", findings: [] };

  assert.equal(evaluation(good, "reviewer-1", "session-1", candidate).sessionId, "session-1");
  for (const change of [{ candidate: "b".repeat(40) }, { approval: true }, { approval: undefined }, { findings: "none" }, { summary: "" }])
    assert.throws(() => evaluation({ ...good, ...change }, "reviewer-1", "session-1", candidate));
});

test("new standalone work captures resolved branches instead of requiring an observed commit", () => {
  const request = developmentRequest({ schemaVersion: 2, process: "latest", thread: "conversation", member: "app", task: "Fix source", acceptanceCriteria: ["Checks pass"], publishCandidate: false });
  const members = [{ path: "app", commit: "b".repeat(40) }, { path: "library", commit: "c".repeat(40) }];
  const captured = resolveDevelopmentRequest(request, members);

  assert.equal(captured.baseCommit, "b".repeat(40));
  assert.equal("baseCommit" in request, false);
  members[0].commit = "d".repeat(40);
  assert.equal(captured.baseCommit, "b".repeat(40), "Already captured work does not chase branch advances");
  assert.equal(resolveDevelopmentRequest(request, members).baseCommit, "d".repeat(40));
  assert.throws(() => resolveDevelopmentRequest(request, []));
  assert.equal(resolveDevelopmentRequest(developmentRequest({ ...request, baseCommit: "a".repeat(40) }), members).baseCommit, "a".repeat(40), "Historical explicit input remains readable");
});

test("built-in development refuses a third reviewer before setup; another graph can own a different roster", async () => {
  const request = developmentRequest({ schemaVersion: 2, process: "roster", thread: "conversation", member: "app", task: "Fix source", acceptanceCriteria: ["Checks pass"], reviewers: 3 });

  // No source or evidence services are supplied: rejection must precede setup,
  // native execution and every effect-capable allocation.
  await assert.rejects(runDevelopment("unused", request, undefined as any, undefined as any, "1-1", undefined as any, async () => {}), /violates selected workflow contract/);
});

test("real Spec Kit loops, freezes candidates and overlaps all three evaluators; exhaustion never accepts", { timeout: 600000 }, async () => {
  await mkdir(".test-state", { recursive: true });
  const home = await mkdtemp(resolve(".test-state/development-")), previous = { ...process.env };
  let mode = "retry", cycle = 0, maximum = 0, active = 0;
  const rounds = new Map<string, number>();
  const waiting: (() => void)[] = [];
  let inferenceFailure: unknown;
  const server = createServer((req, res) => { void (async () => {
    let body = "";

      for await (const part of req) body += part;
    const payload = JSON.parse(body);
    const text = payload.messages.map((m: any) => typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((p: any) => p.text ?? "").join("\n") : "").join("\n");
    const role = text.match(/Assigned role: (implementer|reviewer-[123]|tester)/)?.[1];

    assert(role); cycle = Number(text.match(/"cycle":(\d+)/)?.[1]); assert(cycle > 0);
    const key = `${mode}-${cycle}-${role}`, round = rounds.get(key) ?? 0;

      rounds.set(key, round + 1);

    if (payload.messages.some((m: any) => m.role === "tool" && String(m.content).includes('"receipt"'))) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(`data: ${JSON.stringify({ id: "submitted", choices: [{ index: 0, delta: { role: "assistant", content: "Result submitted." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);

      return;
    }

    if (role === "implementer" && round === 0) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const delta = { role: "assistant", content: "", tool_calls: [{ index: 0, id: `environment-${cycle}-${round}`, type: "function", function: {
        name: "workspace_operation", arguments: JSON.stringify({ area: "help" }) } }] };

      res.end(`data: ${JSON.stringify({ id: "environment", choices: [{ index: 0, delta, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`);

      return;
    }

    if (role !== "implementer" && round === 0) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const delta = { role: "assistant", content: "", tool_calls: [{ index: 0, id: `diff-${cycle}-${role}`, type: "function", function: {
        name: "workspace_operation", arguments: JSON.stringify({ area: "evidence", operation: "diff", args: { offset: 0 } }) } }] };

      res.end(`data: ${JSON.stringify({ id: "diff", choices: [{ index: 0, delta, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`);

      return;
    }

    const step = round - 1;
    let delta: any, finish = "stop";

    if (role === "implementer") {
      assert(!text.includes("environment list/read") && !text.includes("environment materialize/restore"), "Role help must not advertise retired S3 definition operations");

      if (mode.includes("integration") && cycle > 1) {
        assert(text.includes('"sessionMode":"fresh"'));
        assert(text.includes('"priorSessionId":'));
        assert(text.includes('"destination":'));
        assert(text.includes('"priorChecks":'));
        assert(text.includes('"verification":{"commands":[['), "Handoff contains actual required argv");
        assert(text.includes('"outcomes":[{"commandId":'));
        assert.match(text, /"exitCode":[01],"outcome":"(completed|failed)"/);
        assert(text.includes('verification-outcomes.json'));

        if (mode.endsWith("conflict")) assert(text.includes('"conflicts":["answer.txt"]'));
      }

      if (step === 0) {
        finish = "tool_calls";
        delta = { role: "assistant", content: "", tool_calls: [{ index: 0, id: `workspace-${cycle}`, type: "function", function: {
          name: "workspace_operation", arguments: JSON.stringify({ area: "workspace", operation: "read", args: { member: "library", path: "setup.txt" } }) } }] };
      } else if (step === 1) {
        assert(text.includes("pinned sibling setup"), "Implementer can inspect captured sibling setup");
        assert(!text.includes("mutable sibling setup"));
        finish = "tool_calls";
        delta = { role: "assistant", content: "", tool_calls: [{ index: 0, id: `write-${cycle}`, type: "function", function: {
          name: "workspace_operation", arguments: JSON.stringify({ area: "files", operation: "write", args: { path: "answer.txt", content: `fixed cycle ${cycle}\n` } }) } }] };
      } else if (step === 2) {
        finish = "tool_calls";
        delta = { role: "assistant", content: "", tool_calls: [{ index: 0, id: `command-${cycle}`, type: "function", function: {
          name: "workspace_operation", arguments: JSON.stringify({ area: "execute", operation: "run", args: { argv: [process.execPath, "-e", "require('node:fs').writeFileSync(require('node:path').join(process.env.HOME,'implementer-only'),'private');console.log('implementation-command-proof');" + (mode.startsWith("standalone") ? `require('node:fs').writeFileSync('setup.cjs', ${JSON.stringify("require('node:fs').writeFileSync(require('node:path').join(process.env.HOME,'native-setup'),'ready');")})` : "")] } }) } }] };
      } else delta = { role: "assistant", content: JSON.stringify({ summary: "Implemented the fixture", paths: mode.startsWith("standalone") ? ["answer.txt", "setup.cjs", ...(mode.includes("integration") && cycle > 1 ? ["destination.txt"] : [])] : ["answer.txt"], environment: { summary: "Project-owned native setup", declarationPaths: mode.startsWith("standalone") ? ["setup.cjs"] : [], limitations: ["Not a fresh-runner qualification"], maintenance: { disposition: mode.startsWith("standalone") ? "git" : "unchanged", reason: mode.startsWith("standalone") ? "Persist setup script in the candidate, without an S3 proposal" : "No toolchain changes needed" } } }) };
    } else {
      assert(text.includes("+fixed cycle"), "Evaluator can read exact candidate diff through bounded evidence");

      if (step === 0) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const delta = { role: "assistant", content: "", tool_calls: [{ index: 0, id: `evidence-${cycle}-${role}`, type: "function", function: {
          name: "workspace_operation", arguments: JSON.stringify({ area: "evidence", operation: "implementation", args: { offset: 0 } }) } }] };

        res.end(`data: ${JSON.stringify({ id: "evidence", choices: [{ index: 0, delta, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`);

        return;
      }

      assert(text.includes("implementation-command-proof"), "Evaluators must receive actual implementer command evidence");
      assert(text.includes('"exitCode":0'));
      assert(text.includes("Project-owned native setup"), "Evaluator receives environment evidence");

      if (role === "tester" && mode.startsWith("standalone") && step === 1) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const delta = { role: "assistant", content: "", tool_calls: [{ index: 0, id: `setup-${cycle}`, type: "function", function: {
          name: "workspace_operation", arguments: JSON.stringify({ area: "execute", operation: "run", args: { argv: [process.execPath, "-e", "const fs=require('node:fs'),p=require('node:path');if(fs.existsSync(p.join(process.env.HOME,'implementer-only')))process.exit(1);require('./setup.cjs')"] } }) } }] };

        res.end(`data: ${JSON.stringify({ id: "setup", choices: [{ index: 0, delta, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`);

        return;
      }

      if (role === "tester" && mode.startsWith("standalone") && mode !== "standalone-no-checks" && step === 2) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const delta = { role: "assistant", content: "", tool_calls: [{ index: 0, id: `checks-${cycle}`, type: "function", function: {
          name: "workspace_operation", arguments: JSON.stringify({ area: "verification", operation: "run", args: { commands: [[process.execPath, "-e", (mode === "standalone-failed-checks" || mode.endsWith("check-repair") && cycle === 2) ? "process.exit(1)" : "const fs=require('node:fs');if(fs.readFileSync(require('node:path').join(process.env.HOME,'native-setup'),'utf8')!=='ready'||!fs.readFileSync('answer.txt','utf8').includes('fixed'))process.exit(1)"]] } }) } }] };

        res.end(`data: ${JSON.stringify({ id: "checks", choices: [{ index: 0, delta, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`);

        return;
      }

      const candidate = text.match(/"candidate":"([a-f0-9]{40})"/)?.[1];

        assert(candidate);
      active++; maximum = Math.max(maximum, active);
      await new Promise<void>(ok => { waiting.push(ok);

          if (waiting.length === (mode.startsWith("standalone-three") ? 4 : 3)) waiting.splice(0).forEach(resolve => resolve()); });
      active--;
      const approve = (mode.startsWith("standalone") || mode === "failed-tests" || mode === "retry" && (cycle > 1 || role !== "reviewer-1")) && !(mode === "standalone-three-rejected" && role === "reviewer-3") && !(mode.endsWith("reject-repair") && cycle === 2 && role === "reviewer-1");

      delta = { role: "assistant", content: JSON.stringify({ candidate, approval: approve ? "approve" : "reject", summary: `Independent ${role}`, findings: approve ? [] : ["Fixture requires another pass"] }) };
    }

    if (finish === "stop") {
      assert(text.includes("agent_result_submit"), "Production role prompt requires explicit submission");
      finish = "tool_calls";
      delta = { role: "assistant", content: "", tool_calls: [{ index: 0, id: `submit-${cycle}-${role}`, type: "function", function: {
        name: "agent_result_submit", arguments: JSON.stringify({ key: "primary", payload: JSON.parse(delta.content) }) } }] };
    }

    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const chunk of [{ choices: [{ index: 0, delta, finish_reason: null }] }, { choices: [{ index: 0, delta: {}, finish_reason: finish }] }])
      res.write(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "test-model", ...chunk })}\n\n`);
    res.end("data: [DONE]\n\n");
  })().catch(error => { inferenceFailure ??= error; res.writeHead(500).end(String(error)); }); });

  await new Promise<void>(ok => server.listen(0, "127.0.0.1", ok));

  try {
    Object.assign(process.env, { HOME: home, INFERENCE_BASE_URL: `http://127.0.0.1:${(server.address() as any).port}/v1`, INFERENCE_API_KEY: "test",
      CF_ACCESS_CLIENT_ID: "test", CF_ACCESS_CLIENT_SECRET: "test", WORKFLOW_MODEL: "test-model", DEVELOPMENT_NIX_CACHE_ENABLED: "false",
      S3_CACHE_BUCKET: "unused-definition-store", S3_CACHE_ACCESS_KEY_ID: "test", S3_CACHE_SECRET_ACCESS_KEY: "test", S3_CACHE_URL: "https://invalid.example" });

    for (mode of ["retry", "exhausted", "failed-tests", "standalone", "standalone-no-checks", "standalone-failed-checks", "standalone-three", "standalone-three-rejected", "standalone-delivery", "standalone-delivery-fetch-cancel", "standalone-delivery-intent-cancel", "standalone-delivery-barrier-failed", "standalone-integration", "standalone-integration-conflict", "standalone-integration-unavailable", "standalone-integration-reject-repair", "standalone-integration-check-repair", "standalone-integration-cancel", "standalone-integration-finalize", "standalone-integration-late", "standalone-integration-exhausted", "standalone-finalization-cancel", "standalone-finalization-deadline", "upload-failure"]) {
      cycle = 0; maximum = 0;
      const directory = join(home, mode), root = join(directory, "workspace"), app = join(root, "app");

      await mkdir(app, { recursive: true });
      localGit(app, ["init", "--quiet", "-b", "feature"]); await writeFile(join(app, "answer.txt"), "broken\n");
      localGit(app, ["add", "."]);
      localGit(app, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "initial"]);
      const baseCommit = localGit(app, ["rev-parse", "HEAD"]), saved = new Map<string, any>();
      const library = join(root, "library");

      await mkdir(library);
      localGit(library, ["init", "--quiet", "-b", "main"]); await writeFile(join(library, "setup.txt"), "pinned sibling setup\n");
      localGit(library, ["add", "."]); localGit(library, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "initial"]);
      const libraryCommit = localGit(library, ["rev-parse", "HEAD"]);

      await writeFile(join(library, "setup.txt"), "mutable sibling setup\n");
      const sources = new Sources(root, directory, [{ path: "app", repository: "owner/app", branch: "refs/heads/feature", commit: baseCommit },
        { path: "library", repository: "other-owner/library", branch: "refs/heads/main", commit: libraryCommit }], {} as any, true, mode);
      let observations = 0, deliveryFetches = 0, pushes = 0;

      if (mode.includes("integration") || mode.includes("delivery") || mode.includes("finalization")) {
        const remote = join(directory, "remote.git");

        await mkdir(remote); localGit(remote, ["init", "--bare", "--quiet"]);
        localGit(app, ["push", "--quiet", remote, "HEAD:refs/heads/feature"]);

        sources.github.git = async (cwd, args) => {
          if (args[0] === "fetch" && ++deliveryFetches === 2 && mode.endsWith("fetch-cancel")) {
            cancellation.abort(Error("Cancelled while delivery fetch was pending")); await new Promise(ok => setTimeout(ok, 20));
          }

          if (args[0] === "push") pushes++;

          if (mode.includes("integration") && args[0] === "fetch" && (observations++ === 0 || mode.endsWith("exhausted") || mode.endsWith("late") && observations === 3)) {
            await writeFile(join(app, "destination.txt"), `destination ${observations}\n`);

            if (mode.endsWith("conflict")) await writeFile(join(app, "answer.txt"), "destination conflict\n");

            localGit(app, ["add", "."]);
            localGit(app, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "destination advance"]);
            localGit(app, ["push", "--quiet", remote, "HEAD:refs/heads/feature"]);
          }

          return localGit(cwd, args.map(arg => arg === "https://github.com/owner/app.git" ? remote : arg));
        };
      }

      const request = developmentRequest(mode.startsWith("standalone") ? { schemaVersion: 2, process: mode, thread: "conversation", member: "app", task: "Fix answer.txt", acceptanceCriteria: ["Answer contains fixed"], publishCandidate: false, ...(mode.startsWith("standalone-three") ? { reviewers: 3 } : {}) } : { schemaVersion: 1, process: mode, bead: "task-fixture", member: "app", baseCommit, task: "Fix answer.txt", acceptanceCriteria: ["Answer contains fixed"],
        setupCommands: [[process.execPath, "-e", "const fs=require('node:fs'),p=require('node:path').join(process.env.HOME,'.npm','cache','a','b','c','d','e','f','g','h','i');fs.mkdirSync(p,{recursive:true});fs.writeFileSync(require('node:path').join(p,'index.json'),'package-cache-not-native-evidence')"]],
        testCommands: [[process.execPath, "-e", mode === "failed-tests" ? "process.exit(1)" : "if(!require('node:fs').readFileSync('answer.txt','utf8').includes('fixed'))process.exit(1)"]], publishCandidate: false });
      const binding = developmentBinding({ workspace: "fixture", workspace_ref: "ws-fixture" }, request);
      const key = `development/${digest(binding)}`;

      saved.set("identity.json", { binding, executionId: "1-1", request });
      const uploadError = Error("original production-control stdout upload failed");
      const evidence = new ExecutionEvidence(binding, "1-1", async (suffix, value: any) => {
        if (mode === "upload-failure" && value.events?.some((event: any) => event.kind === "pi" && event.data?.event?.type === "agent_end")) throw uploadError;

        saved.set(`evidence/${suffix}`, structuredClone(value));
      });
      const cancellation = new AbortController();
      const finalizationError = Error("injected integrated reviewer late finalization failure");

      const save = async (key: string, value: unknown) => {
        if (mode.endsWith("barrier-failed") && key.endsWith("/pre-publication.json")) throw Error("Approval publication barrier persistence failed");

        if (mode.endsWith("finalize") && key === "cycles/2/capture/reviewer-1.json") throw finalizationError;

        saved.set(key, structuredClone(value));

        if (mode.endsWith("intent-cancel") && key.startsWith("delivery/") && key.endsWith("/intent.json")) {
          cancellation.abort(Error("Cancelled while durable delivery intent was pending")); await new Promise(ok => setTimeout(ok, 20));
        }

        if (mode.endsWith("cancel") && key === "cycles/2/candidate.json") cancellation.abort(Error("integration cancelled"));

        if (mode.endsWith("unavailable") && key === "cycles/2/sessions/implementer.json")
          await rm(join(directory, "agents/c1-implementer"), { recursive: true, force: true });
      };

      try {
        if (mode.startsWith("standalone-delivery-")) {
          await assert.rejects(runDevelopment(directory, request, sources, binding, "1-1", evidence, save, cancellation.signal,
            { delivery: { read: async key => saved.get(key) } }));
          assert.equal(pushes, 0, "Cancellation/approval finalization failure must prevent external source writes");
          assert.equal(localGit(join(directory, "remote.git"), ["rev-parse", "refs/heads/feature"]), baseCommit);
          assert(saved.has("cycles/1/candidate-bundle.json"));
          assert.equal(saved.get("progress.json").status, "uncertain");
          assert(!saved.has("delivery.json"));

          if (mode.endsWith("intent-cancel")) {
            assert([...saved.keys()].some(key => key.startsWith("delivery/") && key.endsWith("/intent.json")));
            assert(![...saved.keys()].some(key => key.startsWith("delivery/") && key.endsWith("/receipt.json")));
          }

          continue;
        }

        if (mode.includes("integration") && (mode.endsWith("cancel") || mode.endsWith("finalize"))) {
          await assert.rejects(runDevelopment(directory, request, sources, binding, "1-1", evidence, save, cancellation.signal,
            { delivery: { read: async key => saved.get(key) } }));
          assert.equal(saved.get("progress.json").status, "uncertain");
          assert(saved.has("cycles/2/candidate-bundle.json"), "Interrupted integrated candidate remains recoverable");
          assert(!saved.has("delivery.json"));
          assert(![...saved.keys()].some(key => key.startsWith("effects/")));

          if (mode.endsWith("finalize")) {
            assert(saved.has("cycles/2/results/reviewer-1.json"), "Answer precedes failed finalization");
            assert(!saved.has("cycles/2/evaluations/reviewer-1.json"), "Incomplete finalization cannot approve");
          }

          continue;
        }

        if (mode.includes("finalization")) {
          const cancellation = new AbortController(), reason = Error("Development cancelled during engine persistence");
          let finalized = false;

          await assert.rejects(runDevelopment(directory, request, sources, binding, "1-1", evidence,
            async (key, value: any) => {
              saved.set(key, structuredClone(value));

              if (key === "engine.json" && value.state.status === "accepted") {
                finalized = true;

                if (mode.endsWith("cancel")) { cancellation.abort(reason); await new Promise(ok => setTimeout(ok, 20)); }
                else await new Promise(ok => setTimeout(ok, 21000));
              }
            }, cancellation.signal, { timeoutMs: mode.endsWith("deadline") ? 20000 : undefined,
              delivery: { read: async key => saved.get(key) } }),
          mode.endsWith("deadline") ? /Development outer execution deadline exceeded \(20000 ms\)/ : error => error === reason);
          assert(finalized, "Fault must occur after real native roles accept the candidate");
          assert.equal(saved.get("engine.json").state.status, "uncertain");
          assert.equal(saved.get("progress.json").status, "uncertain");
          assert(saved.get("engine.json").failure);
          assert.equal(pushes, 1, "A post-publication failure cannot undo the observed non-force landing");
          assert.equal(localGit(join(directory, "remote.git"), ["rev-parse", "refs/heads/feature"]), saved.get("engine.json").state.candidate);
          assert.equal(saved.get("finalization-failure.json").retainedDelivery.status, "delivered");
          assert.equal(saved.get("finalization-failure.json").retainedDelivery.candidate, saved.get("engine.json").state.candidate);
          continue;
        }

        if (mode === "upload-failure") {
          await assert.rejects(runDevelopment(directory, request, sources, binding, "1-1", evidence,
            async (key, value) => { saved.set(key, structuredClone(value)); }, undefined, { read: async key => saved.get(key) }), error => error === uploadError);
          assert.equal(saved.get("engine.json").failure, uploadError.message);
          // The fatal upload can stop Spec Kit before complete() projects the
          // answer into results/. Its sealed submission remains authoritative;
          // assert retained validated work rather than a timing-dependent view.
          const retained = saved.get("cycles/1/results/implementer.json")?.result ?? saved.get("cycles/1/submissions/implementer.json")?.payload;

          assert.equal(retained?.summary, "Implemented the fixture");
          assert.equal(saved.get("progress.json").status, "uncertain");
          assert(saved.get("progress.json").roles.every((role: any) => role.status === "failed"));
          continue;
        }

        // Three-reviewer coverage remains an explicit alternative graph, rather
        // than an override of the built-in four-agent workflow.
        const customGraph = mode.startsWith("standalone-three") ? parse(await readFile(new URL("../development.yml", import.meta.url), "utf8")) : undefined;

        if (customGraph) {
          customGraph["x-host"].inputSchema.properties.assignment.properties.reviewers.const = 3;
          customGraph.steps[0].steps[0].steps.find((step: any) => step.id === "evaluators").max_concurrency = 4;
        }

        const result = await runDevelopment(directory, request, sources, binding, "1-1", evidence, save, undefined, { read: async key => saved.get(key),
          ...(customGraph ? { definition: stringify(customGraph) } : {}),
          ...((mode.includes("integration") || mode === "standalone-delivery") ? { delivery: { read: async (key: string) => saved.get(key) } } : {}) }).catch(error=>{
          const engine=saved.get("engine.json");

          throw new Error(`Native fixture ${mode} failed: ${engine?.output?.slice(-4000)} ${engine?.stderr?.slice(-2000)}`,{cause:error});
        });

        if (mode === "standalone-delivery") {
          assert.equal(result.status, "accepted");
          assert.equal(result.cycle, 1);
          assert.equal(saved.get("delivery.json")?.status, "delivered", "Ordinary control destination settles its own span");
          continue;
        }

        if (mode.includes("integration")) {
          assert.equal(result.status, mode.endsWith("exhausted") ? "exhausted" : "accepted");
          assert.equal(result.integration?.round, (mode.endsWith("exhausted") || mode.endsWith("late")) ? 2 : 1);
          assert.equal(result.cycle, (mode.endsWith("exhausted") || mode.endsWith("late") || mode.endsWith("repair")) ? 3 : 2);
          assert.equal(result.integration?.sessionMode, "fresh");
          assert.notEqual(result.integration?.sessionId, result.integration?.priorSessionId);
          assert(result.history.every(h => h.evaluations.every(e => e.candidate === h.candidate)));

          if (mode.endsWith("check-repair")) assert.equal(result.history[1].testsPassed, false);

          if (mode.endsWith("reject-repair")) assert(result.history[1].evaluations.some(e => e.approval === "reject"));

          assert(result.history.at(-1)?.testsPassed);
          assert(saved.has(`cycles/${result.cycle}/candidate-bundle.json`));
          assert.equal(new Set(result.history.map(h => h.candidate)).size, result.cycle);
          assert(saved.has("integration/1/handoff.json"));
          assert.equal(saved.get("delivery.json")?.status, mode.endsWith("exhausted") ? undefined : "delivered");
          continue;
        }

        const accepted = mode === "retry" || mode === "standalone" || mode === "standalone-three";

        assert.equal(result.status, accepted ? "accepted" : "exhausted");
        const count = developmentEvaluators(request).length;

        assert.equal(result.cycle, mode === "standalone" || mode === "standalone-three" ? 1 : mode === "retry" ? 2 : 6); assert.equal(maximum, count);
        assert.equal(result.evaluations.length, count); assert.equal(new Set(result.evaluations.map(e => e.sessionId)).size, count);

        if (mode === "standalone-three-rejected") {
          assert.equal(result.evaluations.find(e => e.role === "reviewer-3")?.approval, "reject", "Receipt-backed rejection never becomes approval");
          assert.equal(saved.has("delivery.json"), false);
        }

        assert(result.history.every(h => h.evaluations.every(e => e.candidate === h.candidate) && h.testsPassed === (!["failed-tests", "standalone-no-checks", "standalone-failed-checks"].includes(mode))));

        if (mode.startsWith("standalone")) {
          assert.equal("bead" in result.binding, false);
          assert.equal(saved.has("bead.json"), false);
          assert.equal(saved.has("cycles/1/verification.json"), mode !== "standalone-no-checks");
        }

        assert(saved.has(`cycles/${result.cycle}/candidate-bundle.json`));
        const environment = saved.get(`cycles/${result.cycle}/environment.json`);

        assert.equal(environment.candidate, result.candidate);
        assert.equal(environment.sources[1].commit, libraryCommit);
        assert.equal(environment.sources[0].commit, result.candidate);
        assert.equal(environment.report.summary, "Project-owned native setup");
        assert.equal(environment.cleanRunnerValidated, false);
        assert.equal(environment.cachePublished, false);

        if (mode.startsWith("standalone")) {
          assert.equal(environment.report.maintenance.disposition, "git");
          assert.deepEqual(environment.gitEnvironment, { base: baseCommit, candidate: result.candidate, qualification: "git-source-only",
            declarations: [{ path: "setup.cjs", mode: "100644", blob: localGit(sources.directory(sources.tasks[0]), ["rev-parse", `${result.candidate}:setup.cjs`]) }] });
        } else assert.equal(environment.gitEnvironment, null);

        assert.equal(environment.commandIds.length, mode.startsWith("standalone") ? 1 : 2);
        const retained = saved.get(`cycles/${result.cycle}/native/implementer.json`);

        assert.equal("environmentCaches" in retained, false);
        assert.equal("environmentProposals" in retained, false);
        assert.equal(retained.piEventsEvidence.sessionId, retained.session.id);
        assert(!Object.keys(retained.files).some(path => path.endsWith("/pi-events.log")), "Streamed stdout must not be embedded twice");
        assert.equal(saved.has("environment-context.json"), false, "Configured S3 credentials must not trigger a legacy definition lookup");
        assert.equal(JSON.stringify(saved.get(`cycles/${result.cycle}/native/implementer.json`).files).includes("package-cache-not-native-evidence"), false);
        assert.equal(saved.get("progress.json").nextStep, accepted ? "deliver-approved-candidate" : "publish-blocked-review");
        assert.equal(JSON.parse(saved.get("engine.json").output).status, "completed");
        assert.equal(saved.get("engine.json").executionPolicy.timeoutMs, 21600000);
        assert.equal(localGit(app, ["rev-parse", "HEAD"]), baseCommit, "No integration into caller branch");
        await evidence.close();
        const starts = [...saved.values()].flatMap(value => value.events ?? []).filter(event => event.kind === "command" && event.data?.state === "started");

        assert(starts.length > 0);
        assert(starts.every(event => event.data.deadlineSeconds === null), "Ordinary setup, shell and verification inherit the owning workflow deadline");
        const read = { prefix: "fixture/", bucket: "fixture", read: async (name: string) => {
          assert(name.startsWith(`${key}/`)); const value = saved.get(name.slice(key.length + 1));

            return value ? { value } : undefined;
        }, client: { send: async (command: any) => {
          assert.equal(command.input.Prefix, `fixture/${key}/evidence/`);

          return { Contents: [...saved.keys()].filter(k => k.startsWith("evidence/")).map(k => ({ Key: `fixture/${key}/${k}` })) };
        } } };
        const summary = await inspectDevelopment(read as any, key, binding);

        assert.equal(summary.agents.length, result.cycle * (count + 1)); assert.equal(summary.evidence.unresolvedOperations, 0);
        assert(summary.evidence.spans > 0); assert.equal(summary.engine.status, "completed");
        assert.equal(JSON.stringify(summary).includes("fixed cycle"), false, "Inspection must not emit native payloads");
      } finally {
        await evidence.close().catch(error => { if (mode !== "upload-failure") throw error; });

        if (process.env.DEVELOPMENT_TEST_EVIDENCE_HOME) {
          await mkdir(process.env.DEVELOPMENT_TEST_EVIDENCE_HOME, { recursive: true, mode: 0o700 });
          await writeFile(join(process.env.DEVELOPMENT_TEST_EVIDENCE_HOME, `${mode}.json`), JSON.stringify(Object.fromEntries(saved)), { mode: 0o600 });
        }
      }
    }

    if (inferenceFailure) throw inferenceFailure;
  } finally {
    server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok()));
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key]; Object.assign(process.env, previous);
    await rm(home, { recursive: true, force: true });
  }
});
