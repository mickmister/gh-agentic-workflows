import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { assert } from "../../../packages/workflow-runtime/src/validation.ts";
import { GitHub, gitEnvironment } from "./github.ts";
import { manifestMembers, materialize, type Manifest, type Member } from "../../../packages/workflow-runtime/src/workspace-files.ts";
import type { Documents } from "../../../agent-workflows/qrspi/helpers/documents.ts";

export async function checkoutWorkspace(home: string, docs: Documents, github: GitHub, workspace: string, prior?: Member[], pinnedManifest?: { text: string; version: string; snapshot: string }) {
  const doc = pinnedManifest ? pinnedManifest : await docs.readAsync("workspace/manifest.json");
  const declared = manifestMembers(JSON.parse(doc.text) as Manifest, workspace);
  const tokens = new Map<string, string>();

  for (const member of declared) tokens.set(member.repository, await github.token(member.repository));
  const root = join(home, "workspace");
  const members = materialize(root, declared, prior, (directory, args, repository) => {
    const token = tokens.get(repository!);

    assert(token, "Missing scoped source token");

    return execFileSync("git", ["-C", directory, ...args], { encoding: "utf8", timeout: 180000, maxBuffer: 8_000_000,
      env: gitEnvironment(process.env, repository!, token), stdio: ["ignore", "pipe", "pipe"] }).trim();
  });

  return { root, members, manifest: { text: doc.text, version: doc.version, snapshot: "snapshot" in doc ? doc.snapshot : doc.commit } };
}

export function output(name: string, value: string) {
  assert(/^[a-z_]+$/.test(name) && !value.includes("\n"), "Invalid Actions output");
  appendFileSync(process.env.GITHUB_OUTPUT!, `${name}=${value}\n`);
}
