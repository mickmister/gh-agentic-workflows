/** Maintained migration: project existing private executions for the Pi Runs browser.
 * No model calls, source writes, dispatch, admission edits or acceptance changes.
 */
import { ListObjectsV2Command } from "@aws-sdk/client-s3";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { assert } from "../../../packages/workflow-runtime/src/validation.ts";
import { PrivateStore, digest } from "../../../packages/workflow-runtime/src/storage.ts";
import { indexDevelopment, updateRunIndex } from "../../../agent-workflows/qrspi/helpers/run-index.ts";

export async function backfillRunIndex(store: PrivateStore, workspace: string, workspaceRef: string, repository: string, changes: boolean) {
  assert(/^[\w-]+$/.test(workspace) && /^ws-[a-f0-9]{32}$/.test(workspaceRef) && /^[\w.-]+\/[\w.-]+$/.test(repository), "Explicit workspace and engine repository required");
  const prefixes: string[] = []; let ContinuationToken: string | undefined;

  do {
    const page = await store.client.send(new ListObjectsV2Command({ Bucket: store.bucket, Prefix: `${store.prefix}development/`, Delimiter: "/", ContinuationToken }));

    prefixes.push(...(page.CommonPrefixes ?? []).map(p => p.Prefix!)); ContinuationToken = page.NextContinuationToken;
    assert(prefixes.length <= 1000, "Migration exceeds 1000 executions; split the source prefix");
  } while (ContinuationToken);

  const github = (path: string) => JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8", timeout: 60000, maxBuffer: 8_000_000 }));
  let indexed = 0, summaries = 0, unavailable = 0;

  for (const prefix of prefixes) {
    const reference = prefix.slice(store.prefix.length).replace(/\/$/, "");

    assert(/^development\/[a-f0-9]{64}$/.test(reference), "Unexpected development prefix");
    const read = async (name: string) => (await store.read(`${reference}/${name}`))?.value;
    const identity = await read("identity.json");

    if (!identity || identity.binding?.workspace !== workspace || identity.binding?.workspace_ref !== workspaceRef) continue;

    assert(reference === `development/${digest(identity.binding)}`, "Historical identity digest mismatch");
    const [run, attempt] = identity.executionId.split("-");
    const metadata = github(`repos/${repository}/actions/runs/${run}/attempts/${attempt}`);

    assert(metadata.id === Number(run) && metadata.run_attempt === Number(attempt) && (!identity.engineSha || metadata.head_sha === identity.engineSha), "Historical Actions association mismatch");
    const key = await indexDevelopment(store, identity, repository, metadata.created_at);

    for (const name of ["progress.json", "result.json", "analysis/result.json", "analysis/status.json"]) { const value = await read(name);

      if (value) await updateRunIndex(store, key, name, value); }

    const progress = await read("progress.json");

    if (progress?.candidate && Number.isSafeInteger(progress.cycle) && progress.cycle > 0) {
      const suffix = `cycles/${progress.cycle}/changes.json`; let summary = await read(suffix);

      if (!summary && changes) {
        const source = await read("source-vector.json"), member = source?.members?.find((m: any) => m.path === source.request?.member), base = source?.request?.baseCommit;

        try {
          assert(member && /^[a-f0-9]{40}$/.test(base), "Source base unavailable");
          const compared = github(`repos/${member.repository}/compare/${base}...${progress.candidate}`);

          assert(compared.base_commit?.sha === base && compared.merge_base_commit?.sha === base && compared.commits?.some((c: any) => c.sha === progress.candidate), "Incomplete pinned source comparison");
          const files = compared.files;

          assert(Array.isArray(files) && files.length <= 300, "Comparison file bound exceeded");
          summary = { schemaVersion: 1, repository: member.repository, base, candidate: progress.candidate, generatedAt: new Date().toISOString(), diffOptions: "GitHub pinned ancestor comparison; rename-aware", fileCount: files.length, filesPartial: files.length === 300,
            additions: files.reduce((n: number, f: any) => n + f.additions, 0), deletions: files.reduce((n: number, f: any) => n + f.deletions, 0), commits: compared.commits.map((c: any) => c.sha), commitsPartial: compared.commits.length !== compared.total_commits,
            files: files.map((f: any) => ({ path: f.filename, status: f.status, additions: f.additions, deletions: f.deletions, binary: false })),
            patch: files.map((f: any) => `diff --git a/${f.filename} b/${f.filename}\n${f.patch ?? "[Patch unavailable: binary, large, or omitted by GitHub]"}`).join("\n"), patchUnavailable: files.some((f: any) => !f.patch) ? "Some file patches omitted by GitHub" : undefined };

          if (Buffer.byteLength(JSON.stringify(summary)) > 2_500_000) { delete summary.patch; summary.patchUnavailable = "Patch exceeds browser record bound"; }

          await store.put(`${reference}/${suffix}`, summary, { create: true }); summaries++;
        } catch { unavailable++; }
      }

      if (summary) await updateRunIndex(store, key, suffix, summary);
    }

    indexed++;
  }

  return { indexed, summaries, unavailable };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2), value = (name: string) => args[args.indexOf(name) + 1];

  assert(args.includes("--workspace") && args.includes("--workspace-ref") && args.includes("--repository"), "Usage: backfill-run-index --workspace NAME --workspace-ref REF --repository OWNER/ENGINE [--changes]");
  console.log(JSON.stringify(await backfillRunIndex(new PrivateStore(), value("--workspace"), value("--workspace-ref"), value("--repository"), args.includes("--changes"))));
}
