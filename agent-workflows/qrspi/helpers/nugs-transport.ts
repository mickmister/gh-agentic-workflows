#!/usr/bin/env -S node --experimental-strip-types
// Published nugs owns transport and expected-version checks (not atomic CAS).
// Retry only an individual document write, never the review CLI invocation.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { Documents } from "./documents.ts";
import { privateCommandDiagnostic } from "../../../packages/workflow-runtime/src/publication-command.ts";

if (!process.env.NUGS_STORAGE_URL) process.exit(1);

const args = process.argv.slice(2);

const flag = (name: string) => { const i = args.indexOf(name);

  return i < 0 ? undefined : args[i + 1]; };

if (args[0] === "documents" && args[1] === "upsert") {
  try {
    const allowed = new Set(["--workspace", "--name", "--expected", "--file"]), seen = new Set<string>();

    for (let i = 2; i < args.length; i += 2) {
      if (!allowed.has(args[i]) || seen.has(args[i]) || args[i + 1] === undefined) throw new Error("Unsupported publication arguments");

      seen.add(args[i]);
    }

    const workspace = flag("--workspace"), resource = flag("--name"), expected = flag("--expected"), file = flag("--file") ?? "-";

    if (!workspace || !resource) throw new Error("Missing publication identity");

    const text = readFileSync(file === "-" ? 0 : file, "utf8");
    // Captured by the owning review CLI command and archived privately, including
    // transient attempts that eventually succeed. Never echo this in Actions.
    const docs = new Documents(process.cwd(), workspace, { diagnostic: async value => { console.error(JSON.stringify(value)); } });
    const pin = await docs.save(resource, text, expected ? { resource, version: expected } : undefined);

    console.log(JSON.stringify({ receipt: { name: resource, version: pin.version, commit: pin.snapshot } }));
  } catch (error) { console.error(JSON.stringify(privateCommandDiagnostic(error))); process.exitCode = 1; }
} else {
  const child = spawnSync("nugs", [...args, "--remote", process.env.NUGS_STORAGE_URL], { stdio: "inherit" });

  process.exit(child.status ?? 1);
}
