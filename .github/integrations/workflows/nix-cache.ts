import { resolve } from "node:path";
import { authorizeOperation } from './authorize.ts';
import { fileURLToPath } from "node:url";
import { publish, smoke, inspectAccess, cacheStore } from "../../../packages/workflow-runtime/src/cache/nix-cache.ts";

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];

  await authorizeOperation();
  (mode === "publish" ? publish() : mode === "smoke" ? smoke() : mode === "inspect-access" ? inspectAccess() : Promise.reject(new Error("Unknown cache operation")))
    .catch(async (error: any) => {
      let privateDiagnosticSaved = false;

      if (mode === "publish" && /^\d+$/.test(process.env.GITHUB_RUN_ID ?? "") && /^\d+$/.test(process.env.GITHUB_RUN_ATTEMPT ?? "")) try {
        await cacheStore(process.env).put(`diagnostics/${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}.json`, {
          message: String(error.message).slice(0, 100000), stdout: String(error.stdout ?? "").slice(-100000), stderr: String(error.stderr ?? "").slice(-100000),
        }, { create: true });
        privateDiagnosticSaved = true;
      } catch {}

      const message = String(error.message ?? "");
      const reason = message === "Missing existing S3 cache credentials" ? "missing-s3-cache-credentials" :
        message === "Persistent publisher signing key missing" ? "missing-signing-key" : "cache-validation-or-provider-error";

      console.error(JSON.stringify({ status: "failed", operation: mode, reason, privateDiagnosticSaved, modelWorkLaunched: false }));
      process.exitCode = 1;
    });
}
