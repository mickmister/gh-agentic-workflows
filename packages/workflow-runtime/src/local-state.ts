import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function localState(home: string, value?: unknown): any {
  const file = join(home, "workspace-invocation.json");

  if (value === undefined) return JSON.parse(readFileSync(file, "utf8"));

  mkdirSync(home, { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
}
