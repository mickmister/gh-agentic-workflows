#!/usr/bin/env -S node --experimental-strip-types
// Spec Kit's built-in Pi integration owns dispatch; this is a scoped launcher.
import { spawn } from "node:child_process";
import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { assert } from "../../../packages/workflow-runtime/src/validation.ts";
import { workspaceLaunchConfig } from './launch-config.ts';
import { developmentControl } from "./development-control.ts";

const extra = process.argv.slice(4);

assert(process.argv[2] === "-p" && (extra.length === 0 || extra.length === 2 && extra[0] === "--model" && extra[1]) && /^development:(implementer|reviewer-[123]|tester)$/.test(process.argv[3]), "Unexpected development assignment");
const role = process.argv[3].slice("development:".length);
const launch = await developmentControl("allocate", role, extra[1]);

await writeFile(join(launch.dir, "process.json"), JSON.stringify({ launcherPid: process.pid }), { mode: 0o600 });
const env: NodeJS.ProcessEnv = {};

for (const key of ["PATH", "INFERENCE_BASE_URL", "INFERENCE_API_KEY", "CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET", "WORKFLOW_MODEL", "WORKFLOW_MODEL_METADATA", "WORKFLOW_INFERENCE_RETRY"])
  if (process.env[key]) env[key] = process.env[key];
Object.assign(env, { HOME: launch.dir, PI_CODING_AGENT_DIR: launch.dir, WORKSPACE_AGENT_ROLE: "worker", WORKFLOW_TOOL_SOCKET: launch.socket, WORKFLOW_TOOL_TOKEN: launch.token });
env.WORKFLOW_RESULT_TOOL = "true";
env.WORKFLOW_LAUNCH_CONFIG = await workspaceLaunchConfig(launch.dir);
// Neither control capability nor host credentials reach Pi or its command tools.
let bytes = 0;

async function turn(prompt: string, completion = false) {
  const child = spawn(process.execPath, [fileURLToPath(new URL("../../../packages/workflow-runtime/src/pi-launch.ts", import.meta.url)), ...extra, "--mode", "json", "--print", "--session", join(launch.dir, "sessions/session.jsonl")],
    { cwd: launch.cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  let writes = Promise.resolve(), failure: unknown;
  // The original host deadline still applies; completion additionally has a short
  // local ceiling so rejected/absent submissions cannot consume a whole task run.
  const timer = completion ? setTimeout(() => { failure = new Error("Result completion deadline exceeded"); child.kill("SIGTERM"); }, 120000) : undefined;

  for (const [stream, file] of [[child.stdout!, "pi-events.log"], [child.stderr!, "pi-stderr.log"]] as const) stream.on("data", chunk => {
    bytes += chunk.length;

    if (bytes > 16_000_000) child.kill("SIGTERM");
    else writes = writes.then(() => appendFile(join(launch.dir, file), chunk, { mode: 0o600 })).catch(error => { failure = error; child.kill("SIGTERM"); });
  });

  try {
    child.stdin!.end(prompt);
    const code = await new Promise<number | null>((resolve, reject) => { child.once("error", reject); child.once("close", resolve); });

    await writes;
    assert(!failure && code === 0 && bytes <= 16_000_000, "Native development role failed");
  } finally { clearTimeout(timer); }
}

await turn(launch.prompt);
const completion = await developmentControl("prepare-completion", role);

if (completion.pending) await turn(completion.prompt, true);

console.log(JSON.stringify(await developmentControl("complete", role)));
