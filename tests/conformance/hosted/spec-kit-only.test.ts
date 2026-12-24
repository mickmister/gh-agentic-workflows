import { test } from "node:test";
import { parse } from 'yaml';
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { assertSpecKitCheckpoint } from "../../../agent-workflows/qrspi/helpers/checkpoint.ts";

test("retired checkpoints cannot silently migrate to the only supported execution engine", () => {
  assertSpecKitCheckpoint({ schemaVersion: 2, executionBackend: "spec-kit" });
  for (const checkpoint of [{}, { schemaVersion: 2 }, { executionBackend: "spec-kit" },
    { schemaVersion: 2, executionBackend: "unsupported" }, { schemaVersion: 3, executionBackend: "spec-kit" }])
    assert.throws(() => assertSpecKitCheckpoint(checkpoint), /explicit migration/);
});

test("supported toolchain pins match the lock and entry has one execution path", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  const lock = parse(readFileSync("pnpm-lock.yaml", "utf8").split(/^---$/m).at(-1)!);

  for (const name of ["@earendil-works/pi-coding-agent", "@mickmister/nugs"]) {
    assert.match(pkg.dependencies[name], /^\d+\.\d+\.\d+$/);
    assert.equal(lock.importers['.'].dependencies[name].version.split('(')[0], pkg.dependencies[name]);
  }

  for (const path of ["main.ts", "dispatch.ts", "pi-tools.ts", "execution-backend.ts", "../qrspi-runtime/package.json",
    "../workflows/qrspi-goals.yml"])
    assert.equal(existsSync(path), false, path);
  assert.doesNotMatch(readFileSync("agent-workflows/qrspi/helpers/workspace-turn.ts", "utf8"), /process\.env|piTurn|dispatchWorker/);
  assert.doesNotMatch(readFileSync("agent-workflows/qrspi/helpers/entry.ts", "utf8"), /executionBackend|LEGACY_|QRSPI_EXECUTION_BACKEND/);
});
