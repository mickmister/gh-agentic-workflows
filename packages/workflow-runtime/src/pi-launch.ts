#!/usr/bin/env -S node --experimental-strip-types
// Spec Kit adapters invoke the pinned Pi executable with a scoped tool bridge.
import { spawn } from "node:child_process";
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from "node:url";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { modelPolicy } from "./pi.ts";
import { readLaunchConfig } from './launch-config.ts';
import { assert } from './validation.ts';
import { configureInferenceRetry, InferenceRetryGate, retryPolicy } from "./inference-retry.ts";
import { readRetryState, writeRetryState } from "./inference-retry-state.ts";

// Native Spec Kit per-step --model takes precedence over the legacy default.
const args = process.argv.slice(2), modelIndex = args.indexOf("--model");
const model = modelIndex >= 0 ? args[modelIndex + 1] : process.env.WORKFLOW_MODEL;
const policy = modelPolicy(model!), definition = policy.definition;
const retryFile = await configureInferenceRetry(process.env.PI_CODING_AGENT_DIR!);

await writeFile(join(process.env.PI_CODING_AGENT_DIR!, "model-policy.json"), JSON.stringify(policy), { mode: 0o600 });
const modelFile = join(process.env.PI_CODING_AGENT_DIR!, "models.json");
const config = JSON.parse(await readFile(modelFile, "utf8"));

if (!config.providers.hosted.models.some((entry: any) => entry.id === model)) {
  config.providers.hosted.models.push(definition);
  await writeFile(modelFile, JSON.stringify(config), { mode: 0o600 });
}

const env: NodeJS.ProcessEnv = {};

env.WORKFLOW_INFERENCE_RETRY_POLICY_FILE = retryFile;
// Scope is host-derived and private; never retain credentials or endpoint text.
env.WORKFLOW_INFERENCE_RETRY_SCOPE = createHash("sha256").update(JSON.stringify([
  process.env.INFERENCE_BASE_URL, model, process.env.INFERENCE_API_KEY,
  process.env.CF_ACCESS_CLIENT_ID, process.env.CF_ACCESS_CLIENT_SECRET,
])).digest("hex");
// Validate in the owning launcher too: an extension-load error must never let a
// corrupt restored budget fall back to unguarded inference.
const restoredRetry = await readRetryState(process.env.PI_CODING_AGENT_DIR!, env.WORKFLOW_INFERENCE_RETRY_SCOPE);

if (restoredRetry !== undefined) {
  const gate = new InferenceRetryGate(retryPolicy(), async () => {});

  gate.restore(restoredRetry);
  await writeRetryState(process.env.PI_CODING_AGENT_DIR!, env.WORKFLOW_INFERENCE_RETRY_SCOPE, gate.snapshot());
}

for (const key of [
  "PATH",
  "HOME",
  "PI_CODING_AGENT_DIR",
  "INFERENCE_BASE_URL",
  "INFERENCE_API_KEY",
  "CF_ACCESS_CLIENT_ID",
  "CF_ACCESS_CLIENT_SECRET",
  "WORKFLOW_TOOL_SOCKET",
  "WORKFLOW_TOOL_TOKEN",
  "WORKSPACE_AGENT_ROLE",
  "WORKFLOW_RESULT_TOOL",
  "WORKFLOW_WORKER_TOOLS",
])
  if (process.env[key]) env[key] = process.env[key];
const nativePolicy = process.env.WORKFLOW_NATIVE_POLICY;
const native = nativePolicy ? JSON.parse(await readFile(nativePolicy,'utf8')) : null;

if(nativePolicy) env.WORKFLOW_NATIVE_POLICY=nativePolicy;

const launch = process.env.WORKFLOW_LAUNCH_CONFIG ? await readLaunchConfig(process.env.WORKFLOW_LAUNCH_CONFIG) : null;

assert(!(native && launch), 'Native policy cannot be combined with a launch extension');
assert(!args.some(arg => ['--extension', '-e', '--tools', '--skill', '--provider'].includes(arg) || /^(--extension|--tools|--skill|--provider)=/.test(arg)), 'Launcher arguments cannot widen trusted capabilities');
assert(!launch || env.WORKFLOW_TOOL_SOCKET && env.WORKFLOW_TOOL_TOKEN, 'Launch extension requires an authenticated tool channel');
assert(native || !(env.WORKFLOW_TOOL_SOCKET || env.WORKFLOW_TOOL_TOKEN) || launch, 'Authenticated tool channel requires explicit trusted launch configuration');
const child = spawn(
  process.execPath,
  [
    resolve(dirname(fileURLToPath(import.meta.resolve('@earendil-works/pi-coding-agent'))), 'bundle/cli.js'),
    ...args,
    "--extension", fileURLToPath(new URL("./inference-retry-extension.ts", import.meta.url)),
    ...(native ? [
      '--no-builtin-tools','--tools', [...native.tools,'mcp__never__match'].join(','),
      '--no-approve',
      '--extension',fileURLToPath(new URL('./workflow-native-extension.ts',import.meta.url)),
      '--extension','builtin:mcp','--extension','builtin:codemode','--extension','builtin:tool-search',
      ...(native.resolvedSkills ?? native.skills.map((name:string)=>join(native.snapshot,name))).flatMap((path:string)=>['--skill',path]),
    ] : launch
      ? ["--no-builtin-tools", "--extension", launch.extension, ...launch.skills.flatMap(path => ['--skill', path])]
      : ["--no-tools"]),
    ...(native ? [] : ["--no-mcp"]),
    "--no-extensions",
    "--no-skills",
    "--no-context-files",
    "--no-prompt-templates",
    "--provider",
    "hosted",
    ...(modelIndex < 0 ? ["--model", model!] : []),
  ],
  { stdio: "inherit", env },
);
// Keep the wrapper alive until the native child is stopped; otherwise a bounded
// completion timeout could orphan inference after killing only this wrapper.
let killTimer: ReturnType<typeof setTimeout> | undefined;

for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => {
  child.kill(signal); killTimer ??= setTimeout(() => child.kill("SIGKILL"), 3000);
});
child.on("exit", (code) => { clearTimeout(killTimer); process.exit(code ?? 1); });
child.on("error", () => process.exit(1));
