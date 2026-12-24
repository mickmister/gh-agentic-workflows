import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, lstat } from "node:fs/promises";
import { join } from "node:path";

import { localGit, manifestMembers, sourceDirectory, type Member } from "../workspace-files.ts";


import { nixCacheEnvironment, nixVersion } from "./nix-environment.ts";

import { loadProjectEnvironments, projectPlan, writeProjectSnapshot, projectRecipeId, type ProjectPlan } from "./project-cache.ts";


const exec = promisify(execFile);

export async function assertAbsentProfile(profile: string, stat = lstat) {
  try { await stat(profile); }
  catch (error: any) { if (error.code === "ENOENT") return;

    throw error; }

  throw new Error("Fresh reader already has profile");
}

export type ProjectCacheRequest = { schemaVersion: 1; member: string; environment: string; sources: Member[] };

export function projectCacheRequest(value: any): ProjectCacheRequest {
  assert(value && value.schemaVersion === 1 && Object.keys(value).every(key => ["schemaVersion", "member", "environment", "sources"].includes(key)) &&
    typeof value.environment === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value.environment) &&
    Array.isArray(value.sources) && value.sources.length > 0 && value.sources.length <= 20, "Invalid project cache request");
  assert(value.sources.every((s: any) => s && Object.keys(s).sort().join(",") === "branch,commit,path,repository" &&
    /^[\w.-]+\/[\w.-]+$/.test(s.repository) && /^[a-f0-9]{40}$/.test(s.commit)), "Exact authorized source vector required");
  manifestMembers({ schema_version: 1, workspace: "cache", repositories: value.sources.map((s: Member) => ({ path: s.path, branch: s.branch,
    remotes: [{ name: "origin", url: `https://github.com/${s.repository}.git` }] })) }, "cache");
  assert(value.sources.some((s: Member) => s.path === value.member), "Selected source member missing");

  return { schemaVersion: 1, member: value.member, environment: value.environment, sources: value.sources.map((s: Member) => ({ ...s })) };
}

export async function nix(home: string, args: string[], credentials?: NodeJS.ProcessEnv) {
  await mkdir(home, { recursive: true, mode: 0o700 });
  const child = exec("nix", ["--extra-experimental-features", "nix-command flakes", ...args], {
    env: credentials ? nixCacheEnvironment(credentials, home) : { PATH: process.env.PATH, HOME: home, LANG: "C.UTF-8", CI: "true" },
    timeout: 1_800_000, maxBuffer: 8_000_000,
  });

  child.child.stdin?.end();

  return (await child).stdout.trim();
}

export async function info(home: string, profile: string) {
  const value = JSON.parse(await nix(home, ["path-info", "--json", profile]));

  return Array.isArray(value) ? value[0] : value[profile];
}

export async function prepared(state: string, request: ProjectCacheRequest): Promise<ProjectPlan> {
  const root = join(state, "sources"), directories = new Map(request.sources.map(m => [m.path, sourceDirectory(root, request.sources, m.path)]));

  for (const source of request.sources) {
    assert(localGit(directories.get(source.path)!, ["rev-parse", "HEAD"]) === source.commit &&
      !localGit(directories.get(source.path)!, ["diff", "HEAD", "--"]), "Source changed since exact checkout");
  }

  const definitions = await loadProjectEnvironments(directories.get(request.member)!, request.sources);
  const definition = definitions.find(d => d.name === request.environment);

  assert(definition, "Selected environment not declared");

  return projectPlan(directories, request.sources, request.member, definition);
}

export async function buildProjectProfile(plan: ProjectPlan, state: string) {
  const home = join(state, "nix-home");

  assert(await nix(home, ["--version"]) === `nix (Nix) ${nixVersion}`, "Nix version mismatch");
  const flake = await writeProjectSnapshot(plan, join(state, "snapshot"));

  // print-dev-env builds the bounded environment without executing shellHook or
  // project commands. Neither AWS nor App/signing credentials reach evaluation.
  await nix(home, ["print-dev-env", `path:${flake}#${plan.definition.name}`, "--no-update-lock-file", "--profile", join(state, "profile")]);
  const profile = await nix(home, ["path-info", join(state, "profile")]);

  return { recipeId: projectRecipeId(plan.recipe), profile, narHash: (await info(home, profile)).narHash as string };
}
