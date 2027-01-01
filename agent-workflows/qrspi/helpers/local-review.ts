#!/usr/bin/env -S node --experimental-strip-types
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join, dirname, basename } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { assert } from "../../../packages/workflow-runtime/src/validation.ts";
import { developmentRequest, evaluators } from "./development.ts";
import { developmentBinding } from "./development-context.ts";
import { runDevelopment } from "./development-run.ts";
import { Sources } from "./source-tasks.ts";
import { localGit } from "../../../packages/workflow-runtime/src/workspace-files.ts";
import { ExecutionEvidence } from "./execution-evidence.ts";

/** Local parent entry: candidate capture and I/O only; Spec Kit schedules roles. */
export async function localReview(repository: string, base: string, output: string, task: string, criteria: string[], agents?: { role: string; model: string }[]) {
  repository = resolve(repository); output = resolve(output);
  const candidate = localGit(repository, ["rev-parse", "HEAD"]);

  base = localGit(repository, ["rev-parse", "--verify", `${base}^{commit}`]);
  localGit(repository, ["merge-base", "--is-ancestor", base, candidate]);
  assert(!localGit(repository, ["status", "--porcelain"]), "Commit the candidate before requesting review");
  const definition = parse(await readFile(new URL("../../review.yml", import.meta.url), "utf8"));

  agents ??= JSON.parse(definition.inputs.agents.default);
  assert(agents?.length === 3 && evaluators.every(role => agents!.filter(agent => agent.role === role && typeof agent.model === "string").length === 1), "Review requires exactly two reviewers and one tester");
  // Create-only output prevents accidental replay into an existing execution.
  await mkdir(output, { mode: 0o700 });

  const save = async (key: string, value: unknown) => {
    const path = join(output, key);

    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, JSON.stringify(value, null, 2), { mode: 0o600 });
  };

  const process = `review-${randomUUID().slice(0, 8)}`;
  const member = basename(repository);
  const request = developmentRequest({ schemaVersion: 2, process, thread: "local-review", member, task, acceptanceCriteria: criteria });
  const binding = developmentBinding({ workspace: "local", workspace_ref: "local-review" }, request);
  // The local entry has no publication client or source publication authority.
  const sources = new Sources(dirname(repository), output, [{ path: member, repository: "local/source", branch: "refs/heads/local", commit: candidate }], undefined as any, false, process);
  const evidence = new ExecutionEvidence(binding, process, (key, value) => save(`evidence/${key}`, value));

  await save("identity.json", { binding, executionId: process, repository, base, candidate, agents });

  try {
    const result = await runDevelopment(output, request, sources, binding, process, evidence, save, undefined, {
      reviewBase: base, inputs: { agents }, read: async key => {
        try { return JSON.parse(await readFile(join(output, key), "utf8")); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return;

          throw error; }
      },
    });

    await save("result.json", result);

    return { status: result.status, candidate, output, result: join(output, "result.json") };
  } finally {
    await evidence.close();

    for (const task of sources.tasks) {
      localGit(repository, ["worktree", "remove", "--force", sources.directory(task)]);
      localGit(repository, ["branch", "-D", task.branch]);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [repository, base, output, requestFile] = process.argv.slice(2);

  assert(repository && base && output && requestFile, "Usage: local-review.ts REPOSITORY BASE OUTPUT REQUEST_JSON");
  const request = JSON.parse(await readFile(requestFile, "utf8"));
  const result = await localReview(repository, base, output, request.task, request.acceptanceCriteria, request.agents);

  console.log(JSON.stringify(result, null, 2));

  if (result.status !== "accepted") process.exitCode = 1;
}
