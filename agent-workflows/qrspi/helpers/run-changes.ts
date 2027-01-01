import { execFileSync } from "node:child_process";
import { assert } from "../../../packages/workflow-runtime/src/validation.ts";

/** Net source delta, never a sum of per-commit edits. Renames use delete/add semantics. */
export function sourceChanges(directory: string, repository: string, base: string, candidate: string) {
  assert(/^[\w.-]+\/[\w.-]+$/.test(repository) && /^[a-f0-9]{40}$/.test(base) && /^[a-f0-9]{40}$/.test(candidate), "Invalid source comparison");
  const git = (args: string[]) => execFileSync("git", ["-C", directory, ...args], { encoding: "utf8", maxBuffer: 8_000_000, timeout: 60000 });
  const options = ["--no-ext-diff", "--no-textconv", "--no-renames", base, candidate, "--"];
  const statuses = git(["diff", "--name-status", "-z", ...options]).split("\0");
  const status = new Map<string, string>();

  for (let i = 0; i + 1 < statuses.length; i += 2) status.set(statuses[i + 1], statuses[i]);
  const files = git(["diff", "--numstat", "-z", ...options]).split("\0").filter(Boolean).map(row => {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(row);

    assert(match, "Invalid git numstat");

    return { path: match[3], status: status.get(match[3]) ?? "M", binary: match[1] === "-", additions: match[1] === "-" ? 0 : Number(match[1]), deletions: match[2] === "-" ? 0 : Number(match[2]) };
  });
  const commits = git(["rev-list", "--reverse", `${base}..${candidate}`]).trim().split("\n").filter(Boolean);
  let patch: string | undefined, patchUnavailable: string | undefined;

  try {
    patch = execFileSync("git", ["-C", directory, "diff", "--patch", ...options], { encoding: "utf8", maxBuffer: 2_000_000, timeout: 60000 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOBUFS") throw error;

    patchUnavailable = "Patch exceeds 2 MB; inspect the pinned commits.";
  }

  return { schemaVersion: 1, repository, base, candidate, generatedAt: new Date().toISOString(), diffOptions: "no-renames; no-ext-diff; no-textconv",
    fileCount: files.length, additions: files.reduce((n, f) => n + f.additions, 0), deletions: files.reduce((n, f) => n + f.deletions, 0),
    files: files.slice(0, 2000), filesPartial: files.length > 2000, commitCount: commits.length, commits: commits.slice(0, 1000), commitsPartial: commits.length > 1000,
    patch, patchUnavailable };
}
