import { mkdirSync, writeFileSync, readFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { assert } from "./core.ts";
import { GitHub, gitEnvironment } from "./github.ts";
import { manifestMembers, materialize, type Manifest, type Member } from "./workspace.ts";
import {frozenMembers} from './workflow-provenance.ts';
import type {Source} from './workflow-contract.ts';
import type { Documents } from "./documents.ts";

export function assertSpecKitCheckpoint(value: { schemaVersion?: unknown; executionBackend?: unknown }) {
  assert(value.schemaVersion === 2 && value.executionBackend === "spec-kit", "Unsupported checkpoint: only Spec Kit workspace processes can resume; historical executions require explicit migration");
}

export async function checkoutWorkspace(home: string, docs: Documents, github: GitHub, workspace: string, prior?: Member[], pinnedManifest?: { text: string; version: string; snapshot: string }, sources?: Source[]) {
  const doc = pinnedManifest ? pinnedManifest : await docs.readAsync("workspace/manifest.json");
  const declared = manifestMembers(JSON.parse(doc.text) as Manifest, workspace);
  const tokens = new Map<string, string>();
  for (const member of declared) tokens.set(member.repository, await github.token(member.repository));
  const root = join(home, "workspace");
  const members = materialize(root, declared, sources ? frozenMembers(declared,sources) : prior, (directory, args, repository) => {
    const token = tokens.get(repository!); assert(token, "Missing scoped source token");
    return execFileSync("git", ["-C", directory, ...args], { encoding: "utf8", timeout: 180000, maxBuffer: 8_000_000,
      env: gitEnvironment(process.env, repository!, token), stdio: ["ignore", "pipe", "pipe"] }).trim();
  });
  return { root, members, manifest: { text: doc.text, version: doc.version, snapshot: "snapshot" in doc ? doc.snapshot : doc.commit } };
}
export function output(name: string, value: string) {
  assert(/^[a-z_]+$/.test(name) && !value.includes("\n"), "Invalid Actions output");
  appendFileSync(process.env.GITHUB_OUTPUT!, `${name}=${value}\n`);
}
export function localState(home: string, value?: unknown): any {
  const file = join(home, "workspace-invocation.json");
  if (value === undefined) return JSON.parse(readFileSync(file, "utf8"));
  mkdirSync(home, { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
}
